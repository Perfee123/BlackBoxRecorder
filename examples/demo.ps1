# Run from Windows PowerShell after building the CLI and the lab example.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$workspace = Split-Path $PSScriptRoot -Parent
$bbr = (Resolve-Path (Join-Path $workspace 'target\debug\bbr.exe')).Path
$lab = (Resolve-Path (Join-Path $workspace 'target\debug\examples\lab.exe')).Path
$demo = Join-Path ([IO.Path]::GetTempPath()) ('blackbox-demo-' + [guid]::NewGuid())
$project = Join-Path $demo 'project'
$records = Join-Path $demo 'recordings'
[void][IO.Directory]::CreateDirectory($project)
$utf8 = New-Object Text.UTF8Encoding($false)

function Invoke-Bbr([string[]]$Arguments) {
    $output = & $bbr --json --data-dir $records @Arguments
    if ($LASTEXITCODE -ne 0) { throw "bbr $($Arguments[0]) exited with $LASTEXITCODE" }
    $output | ConvertFrom-Json
}

function Start-Bbr([string[]]$Arguments) {
    $info = New-Object Diagnostics.ProcessStartInfo
    $info.FileName = $bbr
    $info.Arguments = ((@('--json','--data-dir', $records) + $Arguments) | ForEach-Object { '"' + $_ + '"' }) -join ' '
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardInput = $true
    $info.RedirectStandardOutput = $true
    [Diagnostics.Process]::Start($info)
}

function Read-LineJson($Process) {
    $read = $Process.StandardOutput.ReadLineAsync()
    if (-not $read.Wait(20000)) { throw 'Timed out waiting for a JSON line' }
    if (-not $read.Result) { throw 'Process closed stdout before replying' }
    $read.Result | ConvertFrom-Json
}

function Send-Mcp($Process, $Message) {
    $Process.StandardInput.WriteLine(($Message | ConvertTo-Json -Compress -Depth 8))
    $Process.StandardInput.Flush()
}

git -C $project init --quiet
if ($LASTEXITCODE -ne 0) { throw 'Could not initialize the temporary Git project' }
$file = Join-Path $project 'note.txt'
[IO.File]::WriteAllText($file, "before", $utf8)
$recorder = Start-Bbr @('session','start','--project',$project,'--client','demo')
$session = $null
$gateway = $null
try {
    $session = (Read-LineJson $recorder).id
    $baseline = Invoke-Bbr @('session','inspect',$session)
    $first = Invoke-Bbr @('checkpoint','create',$session,'--snapshot')
    [IO.File]::WriteAllText($file, "after", $utf8)
    $second = Invoke-Bbr @('checkpoint','create',$session,'--snapshot')
    $diff = Invoke-Bbr @('checkpoint','diff',$first.id,$second.id)
    if ($diff.kind -ne 'modified') { throw 'Checkpoint comparison did not detect the edit' }
    $verify = Invoke-Bbr @('verify',$session,'--capture-output','--record-args','--','git','--version')

    $config = @{id='lab'; display_name='Local fixture'; timeout_ms=5000; transport=@{type='stdio'; executable=$lab; args=@(); cwd=$project; env=@()}}
    $configFile = Join-Path $demo 'server.json'
    [IO.File]::WriteAllText($configFile, ($config | ConvertTo-Json -Depth 5), $utf8)
    $null = Invoke-Bbr @('mcp','add',$configFile)
    $gateway = Start-Bbr @('mcp','start',$session,'--server','lab')
    Send-Mcp $gateway @{jsonrpc='2.0';id=1;method='initialize';params=@{protocolVersion='2025-11-25';capabilities=@{};clientInfo=@{name='PowerShell demo';version='1'}}}
    $init = Read-LineJson $gateway
    if (-not $init.result.capabilities.tools) { throw 'Gateway did not advertise tools' }
    Send-Mcp $gateway @{jsonrpc='2.0';method='notifications/initialized'}
    Send-Mcp $gateway @{jsonrpc='2.0';id=2;method='tools/list';params=@{}}
    $discovery = Read-LineJson $gateway
    if ('lab__echo' -notin $discovery.result.tools.name) { throw 'Fixture tool missing' }
    Send-Mcp $gateway @{jsonrpc='2.0';id=3;method='tools/call';params=@{name='lab__echo';arguments=@{text='local demo'}}}
    $reply = Read-LineJson $gateway
    if ($reply.result.structuredContent.text -ne 'local demo') { throw 'Routed response did not match the request' }
    Send-Mcp $gateway @{jsonrpc='2.0';id=4;method='tools/call';params=@{name='lab__failure';arguments=@{}}}
    if (-not (Read-LineJson $gateway).result.isError) { throw 'Fixture failure did not propagate' }
    $gateway.StandardInput.Close()
    if (-not $gateway.WaitForExit(15000) -or $gateway.ExitCode -ne 0) { throw 'Gateway shutdown failed' }
    $null = Invoke-Bbr @('session','stop',$session)
    if (-not $recorder.WaitForExit(15000) -or $recorder.ExitCode -ne 0) { throw 'Recorder shutdown failed' }
    $events = Invoke-Bbr @('events','list',$session)
    foreach ($kind in 'file.modified','mcp.tool_response','mcp.tool_failed','verification.finished','session.ended') {
        if ($kind -notin $events.kind) { throw "Missing evidence for $kind" }
    }
    [pscustomobject]@{
        project=$project; recordings=$records; session=$session; baseline=$baseline.git_baseline
        checkpoints=@($first.id,$second.id); changed_paths=@($diff.path); verification=$verify.status
        discovered_tools=$discovery.result.tools.name; routed_reply=$reply.result.structuredContent
        events=$events.Count; final_status=(Invoke-Bbr @('session','inspect',$session)).status
    } | ConvertTo-Json -Depth 8
} finally {
    if ($gateway -and -not $gateway.HasExited) { $gateway.StandardInput.Close(); if (-not $gateway.WaitForExit(5000)) { $gateway.Kill() } }
    if (-not $recorder.HasExited) {
        if ($session) { $null = Invoke-Bbr @('session','stop',$session) }
        if (-not $recorder.WaitForExit(5000)) { $recorder.Kill() }
    }
}
