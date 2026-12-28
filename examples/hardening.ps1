#requires -Version 7.0
# Offline Windows demo. All data lives in two new temporary workspaces.
$ErrorActionPreference='Stop'
$bbr=(Resolve-Path "$PSScriptRoot/../target/debug/bbr.exe").Path
$base=Join-Path ([IO.Path]::GetTempPath()) ('bbr-hardening-'+[guid]::NewGuid())
$source=Join-Path $base 'source'
$target=Join-Path $base 'target'
$data=Join-Path $base 'source-store'
$archive=Join-Path $base 'transfer.bbr'
$policy=Join-Path $base 'policy.json'
$path='src/hello.txt'
$null=[IO.Directory]::CreateDirectory("$source/src")
$null=[IO.Directory]::CreateDirectory($target)
[IO.File]::WriteAllText("$source/$path",'baseline')
function Invoke-DemoBbr([string[]]$Arguments) {
    $result=& $bbr --json --data-dir $data @Arguments
    if($LASTEXITCODE){throw "Failed command $Arguments"}
    ConvertFrom-Json -InputObject ($result -join '') -NoEnumerate
}
function Invoke-DemoSession($Root,[scriptblock]$Run) {
    $info=[Diagnostics.ProcessStartInfo]::new($bbr)
    $info.UseShellExecute=$false
    $info.CreateNoWindow=$true
    $info.RedirectStandardOutput=$true
    foreach($arg in @('--json','--data-dir',$data,'session','start','--project',$Root)){$info.ArgumentList.Add($arg)}
    $proc=[Diagnostics.Process]::Start($info)
    $sid=$null
    try {
        $line=$proc.StandardOutput.ReadLineAsync()
        if(!$line.Wait(30000) -or !$line.Result){throw 'Recorder failed to start'}
        $sid=($line.Result|ConvertFrom-Json).id
        & $Run $sid
    } finally {
        try {
            if($sid){$null=Invoke-DemoBbr @('session','stop',$sid)}
            if(!$proc.WaitForExit(20000) -or $proc.ExitCode){throw 'Recorder failed to stop'}
        } finally {
            if(!$proc.HasExited){$proc.Kill();$proc.WaitForExit()}
            $proc.Dispose()
        }
    }
}
$null=Invoke-DemoBbr @('init','--plaintext')
$cp=Invoke-DemoSession $source {
    param($id)
    '{"mode":"enforce","protected":["src"],"response":"deny"}'|Set-Content -LiteralPath $policy
    $null=Invoke-DemoBbr @('contract','bind',$id,$policy)
    $request='{"hookEventName":"PreToolUse","toolCall":{"name":"write_file","args":{"Path":"src/hello.txt"}}}'
    $result=$request | & $bbr --json --data-dir $data client hook $id antigravity | ConvertFrom-Json
    if($LASTEXITCODE -or $result.decision -ne 'deny'){throw 'Expected a fixture denial'}
    $point=Invoke-DemoBbr @('checkpoint','create',$id,'--snapshot')
    $null=Invoke-DemoBbr @('capsule','export',$id,$archive,'--snapshot',$point.id,'--path',$path,'--encrypt')
    $point.id
}
$migration=Invoke-DemoBbr @('storage','encrypt','--confirm')
$check=Invoke-DemoBbr @('recover','preview',$cp,$path,'--show')
if($migration.protection -ne 'dpapi' -or $check.snapshot.text -ne 'baseline'){throw 'Migration failed'}
$data=Join-Path $base 'destination-store'
$null=Invoke-DemoBbr @('init')
Invoke-DemoSession $target {
    param($id)
    $index=Invoke-DemoBbr @('capsule','inspect',$archive)
    if(!$index.encrypted -or $index.files[0].path -ne $path){throw 'Invalid manifest'}
    $import=Invoke-DemoBbr @('capsule','import',$id,$archive,'--token',$index.token,'--confirm')
    if(Test-Path "$target/src"){throw 'Import wrote a file'}
    $point=$import.imported[0].point
    $preview=Invoke-DemoBbr @('recover','preview',$point,$path)
    $null=Invoke-DemoBbr @('recover','apply',$point,$path,'--token',$preview.token,'--confirm','--parents')
    if([IO.File]::ReadAllText("$target/$path") -ne 'baseline'){throw 'Transfer failed'}
    [IO.File]::WriteAllText("$target/$path",'later work')
    $preview=Invoke-DemoBbr @('recover','preview',$point,$path)
    $result=Invoke-DemoBbr @('recover','apply',$point,$path,'--token',$preview.token,'--confirm')
    if([IO.File]::ReadAllText("$target/$path") -ne 'baseline'){throw 'Replacement failed'}
    $undo=Invoke-DemoBbr @('recover','preview',$result.safety_point,$path)
    $null=Invoke-DemoBbr @('recover','apply',$result.safety_point,$path,'--token',$undo.token,'--confirm')
    if([IO.File]::ReadAllText("$target/$path") -ne 'later work'){throw 'Rollback failed'}
    $journal=Invoke-DemoBbr @('recover','journal',$id)
    $usage=Invoke-DemoBbr @('storage','usage')
    if($journal.Count -ne 3 -or $usage.protection -ne 'dpapi'){throw 'Missing journal or protection'}
    [ordered]@{directory=$base;hook_fixture='denied';migrated=$migration.protection;capsule_version=$index.version
        destination=$usage.protection;rollback='later work';batches=$journal.Count} | ConvertTo-Json
}
