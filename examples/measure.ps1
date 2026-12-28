#requires -Version 7.0
# Windows-only lab load, no external clients. Output and data stay in temp.
param([ValidateRange(1,20000)][int]$Files=3000,[ValidateRange(5,3600)][int]$Seconds=60,[ValidateSet('debug','release')][string]$Profile='debug')
$ErrorActionPreference='Stop'
$base=Join-Path ([IO.Path]::GetTempPath()) ('bbr-load-'+[guid]::NewGuid())
$root=Join-Path $base 'project'
$data=Join-Path $base 'data'
$bbr=(Resolve-Path "$PSScriptRoot/../target/$Profile/bbr.exe").Path
$lab=(Resolve-Path "$PSScriptRoot/../target/$Profile/examples/lab.exe").Path
$null=[IO.Directory]::CreateDirectory($root)
function Invoke-MeasureBbr([string[]]$Arguments){
    $json=& $bbr --json --data-dir $data @Arguments
    if($LASTEXITCODE){throw "bbr $Arguments failed"}
    ConvertFrom-Json -InputObject ($json -join '') -NoEnumerate
}
function Start-MeasureBbr([string[]]$Arguments){
    $info=[Diagnostics.ProcessStartInfo]::new($bbr)
    $info.UseShellExecute=$false
    $info.CreateNoWindow=$true
    $info.RedirectStandardInput=$true
    $info.RedirectStandardOutput=$true
    foreach($arg in (@('--json','--data-dir',$data)+$Arguments)){$info.ArgumentList.Add($arg)}
    [Diagnostics.Process]::Start($info)
}
function Read-MeasureLine($Process){
    $read=$Process.StandardOutput.ReadLineAsync()
    if(-not $read.Wait(60000) -or !$read.Result){throw 'timeout or closed pipe'}
    $read.Result | ConvertFrom-Json
}
function Invoke-LabRequest($Message){
    $gw.StandardInput.WriteLine(($Message|ConvertTo-Json -Depth 6 -Compress))
    $gw.StandardInput.Flush()
    if($Message.id){
        $result=Read-MeasureLine $gw
        if($result.error -or $result.id -ne $Message.id){throw 'MCP lab failure'}
        $result.result
    }
}
for($i=0;$i -lt $Files;$i++){[IO.File]::WriteAllText("$root/$i.txt","file $i")}
$a=$b=$gw=$null
try{
    $timer=[Diagnostics.Stopwatch]::StartNew()
    $a=Start-MeasureBbr @('session','start','--project',$root)
    $sid=(Read-MeasureLine $a).id
    $startup=$timer.ElapsedMilliseconds
    Start-Sleep -Seconds 2
    $a.Refresh()
    $cpu=$a.TotalProcessorTime.TotalMilliseconds
    $timer.Restart()
    Start-Sleep -Seconds 32
    $a.Refresh()
    $idle=[Math]::Round(100*($a.TotalProcessorTime.TotalMilliseconds-$cpu)/$timer.ElapsedMilliseconds,2)
    $ws=[Math]::Round($a.WorkingSet64/1MB,1)
    $b=Start-MeasureBbr @('session','start','--project',$root)
    $other=(Read-MeasureLine $b).id
    $timer.Restart()
    for($i=0;$i -lt 1000;$i++){[IO.File]::WriteAllText("$root/$($i%100).txt","burst $i")}
    $burst=$timer.ElapsedMilliseconds
    Start-Sleep -Seconds 5
    $events=Invoke-MeasureBbr @('events','list',$sid,'--limit','5000')
    $both=Invoke-MeasureBbr @('events','list',$other,'--limit','5000')
    $b.Kill()
    $b.WaitForExit()
    $abandoned=Invoke-MeasureBbr @('session','inspect',$other)
    if($abandoned.status -ne 'interrupted'){throw 'abandoned session was not reconciled'}
    $payload=[byte[]]::new(12MB)
    for($i=0;$i -lt 4;$i++){
        [Security.Cryptography.RandomNumberGenerator]::Fill($payload)
        [IO.File]::WriteAllBytes("$root/blob$i",$payload)
    }
    $timer.Restart()
    $cp=Invoke-MeasureBbr @('checkpoint','create',$sid,'--snapshot')
    $capture=$timer.ElapsedMilliseconds
    $null=Invoke-MeasureBbr @('checkpoint','create',$sid)
    [IO.File]::WriteAllText("$root/blob0","replacement")
    $preview=Invoke-MeasureBbr @('recover','preview',$cp.id,'blob0')
    $timer.Restart()
    $null=Invoke-MeasureBbr @('recover','apply',$cp.id,'blob0','--token',$preview.token,'--confirm')
    $restore=$timer.ElapsedMilliseconds
    $private=$data
    $data=Join-Path $base 'comparison'
    $null=Invoke-MeasureBbr @('init','--plaintext')
    $compare=Start-MeasureBbr @('session','start','--project',$root)
    try {
        $c=(Read-MeasureLine $compare).id
        $timer.Restart()
        $null=Invoke-MeasureBbr @('checkpoint','create',$c,'--snapshot')
        $plain=$timer.ElapsedMilliseconds
        $null=Invoke-MeasureBbr @('session','stop',$c)
        if(!$compare.WaitForExit(60000)){throw 'comparison shutdown failed'}
    }finally{
        if(!$compare.HasExited){$compare.Kill();$compare.WaitForExit()}
        $compare.Dispose()
        $data=$private
    }
    $cfg=Join-Path $base 'lab.json'
    @{id='lab';display_name='measure';transport=@{type='stdio';executable=$lab;cwd=$root}}|ConvertTo-Json -Depth 4|Set-Content $cfg
    $null=Invoke-MeasureBbr @('mcp','add',$cfg)
    $gw=Start-MeasureBbr @('mcp','start',$sid,'--server','lab')
    $null=Invoke-LabRequest @{jsonrpc='2.0';id=1;method='initialize';params=@{protocolVersion='2025-11-25';capabilities=@{};clientInfo=@{name='benchmark';version='1'}}}
    Invoke-LabRequest @{jsonrpc='2.0';method='notifications/initialized'}
    $null=Invoke-LabRequest @{jsonrpc='2.0';id=2;method='tools/list';params=@{}}
    $timer.Restart()
    $calls=0
    while($timer.Elapsed.TotalSeconds -lt $Seconds){
        $calls++
        $result=Invoke-LabRequest @{jsonrpc='2.0';id=($calls+2);method='tools/call';params=@{name='lab__echo';arguments=@{text="probe $calls"}}}
        if($result.structuredContent.text -ne "probe $calls"){throw 'unexpected echo'}
        Start-Sleep -Milliseconds 50
    }
    $elapsed=$timer.ElapsedMilliseconds
    $gw.StandardInput.Close()
    if(!$gw.WaitForExit(15000) -or $gw.ExitCode){throw 'gateway shutdown failed'}
    $timer.Restart()
    $null=Invoke-MeasureBbr @('session','stop',$sid)
    if(!$a.WaitForExit(60000) -or $a.ExitCode){throw 'shutdown failed'}
    $shutdown=$timer.ElapsedMilliseconds
    $usage=Invoke-MeasureBbr @('storage','usage')
    $stats=Invoke-MeasureBbr @('mcp','stats',$sid)
    $timer.Restart()
    $report=Invoke-MeasureBbr @('report',$sid)
    [ordered]@{directory=$base;files=$Files;startup_ms=$startup;idle_sample_s=32;idle_cpu_one_core_pct=$idle;idle_working_set_mib=$ws
        burst_writes=1000;burst_ms=$burst;two_session_edits=@(@($events|Where-Object kind -eq file.modified).Count,@($both|Where-Object kind -eq file.modified).Count)
        killed_session=$abandoned.status;recovery_12mib_ms=$restore;plaintext_checkpoint_ms=$plain;protected_checkpoint_ms=$capture;checkpoint_files=$cp.files;database_bytes=$usage.database_bytes
        mcp_ms=$elapsed;calls=$calls;stats=$stats.tools;shutdown_ms=$shutdown;report_and_parse_ms=$timer.ElapsedMilliseconds;paths=$report.distinct_paths}|ConvertTo-Json -Depth 6
}finally{
    foreach($proc in @($gw,$a,$b)){
        if($proc){if(!$proc.HasExited){$proc.Kill();$proc.WaitForExit()};$proc.Dispose()}
    }
}
