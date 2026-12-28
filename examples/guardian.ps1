#requires -Version 7.0
# Offline demonstration. Only edits the fresh project created below.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$workspace = Split-Path $PSScriptRoot -Parent
$bbr = (Resolve-Path (Join-Path $workspace 'target/debug/bbr.exe')).Path
$lab = (Resolve-Path (Join-Path $workspace 'target/debug/examples/lab.exe')).Path
$base = Join-Path ([IO.Path]::GetTempPath()) ('bbr-guardian-' + [guid]::NewGuid())
$root = Join-Path $base 'fixture'
$data = Join-Path $base 'records'
$policy = Join-Path $base 'policy.json'
$capsule = Join-Path $base 'capsule.json'
$server = Join-Path $base 'lab.json'
$null = [IO.Directory]::CreateDirectory($root)
Write-Host "Disposable Guardian fixture in $base"
$target = Join-Path $root 'actual.txt'
[IO.File]::WriteAllText($target, 'expected')
[IO.File]::WriteAllText((Join-Path $root 'expected.txt'), 'expected')
function Invoke-Recorder([string[]]$Arguments, [int]$ExpectedExit = 0) {
    $response = & $bbr --json --data-dir $data @Arguments
    if ($LASTEXITCODE -ne $ExpectedExit) { throw "Unexpected exit code $LASTEXITCODE for $Arguments" }
    ConvertFrom-Json -InputObject ($response -join "") -NoEnumerate
}
$info = [Diagnostics.ProcessStartInfo]::new($bbr)
$info.UseShellExecute = $false
$info.CreateNoWindow = $true
$info.RedirectStandardOutput = $true
foreach ($arg in @('--json','--data-dir',$data,'session','start','--project',$root)) { $info.ArgumentList.Add($arg) }
$child = [Diagnostics.Process]::Start($info)
$sid = $null
try {
    $ready = $child.StandardOutput.ReadLineAsync()
    if (-not $ready.Wait(20000) -or -not $ready.Result) { throw 'Recorder did not start' }
    $sid = ($ready.Result | ConvertFrom-Json).id
    $check = @('git','diff','--no-index','--exit-code','expected.txt','actual.txt')
    $contract = Invoke-Recorder @('contract','create',$policy)
    $contract.required = ,$check
    $contract.protected = @('actual.txt')
    $contract.repeats = 2
    $contract.max_files = 1
    $contract | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $policy -Encoding utf8
    $null = Invoke-Recorder @('contract','inspect',$policy)
    $before = Invoke-Recorder @('checkpoint','create',$sid,'--snapshot')
    $verify = @('verify',$sid,'--') + $check
    $pass = Invoke-Recorder $verify
    [IO.File]::WriteAllText($target, 'new private work')
    [IO.File]::WriteAllText((Join-Path $root 'Cargo.toml'), '# fixture')
    # Let the recorder see both changes before starting the no-progress window.
    $deadline = [DateTime]::UtcNow.AddSeconds(15)
    do {
        Start-Sleep -Milliseconds 100
        $events = Invoke-Recorder @('events','list',$sid)
        if ([DateTime]::UtcNow -gt $deadline) { throw 'Timed out waiting for filesystem evidence' }
    } until ($events.kind -contains 'file.modified' -and $events.kind -contains 'file.created')
    $null = Invoke-Recorder @('checkpoint','create',$sid)
    $fail = Invoke-Recorder $verify 1
    $null = Invoke-Recorder $verify 1
    '{"type":"verification","exit_code":0}' | & $bbr --json --data-dir $data client import $sid generic | Out-Null
    if ($LASTEXITCODE) { throw 'JSONL import failed' }
    @{id='lab';display_name='Fixture';transport=@{type='stdio';executable=$lab;cwd=$root}} |
        ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $server -Encoding utf8
    $null = Invoke-Recorder @('mcp','add',$server)
    $null = Invoke-Recorder @('mcp','permission','lab','*','deny')
    $null = Invoke-Recorder @('mcp','permission','lab','echo','allow')
    $tools = Invoke-Recorder @('mcp','tools',$sid,'--server','lab')
    if ($tools.Count -ne 1 -or $tools[0].name -ne 'lab__echo') { throw 'Unexpected tool exposure' }
    $null = Invoke-Recorder @('session','stop',$sid)
    if (-not $child.WaitForExit(20000) -or $child.ExitCode) { throw 'Recorder did not stop cleanly' }
    $scan = Invoke-Recorder @('guardian',$sid,'--contract',$policy)
    if ($scan.signals.kind -notcontains 'pass_to_fail' -or $scan.possible_loops.kind -notcontains 'failed_verification') {
        throw "Missing regression or loop. Signals $($scan.signals.kind) and loops $($scan.possible_loops.kind)"
    }
    $evaluation = Invoke-Recorder @('contract','evaluate',$sid,$policy)
    if ($evaluation.violations.code -notcontains 'max_files' -or $evaluation.required[0].state -ne 'not_passed') {
        throw 'Missing scope or verification finding'
    }
    $report = Invoke-Recorder @('report',$sid)
    if ($report.prior_violations.Count -ne $evaluation.newly_recorded) { throw 'Missing persisted violations' }
    $note = Invoke-Recorder @('memory','add',$sid,'error','Mismatch')
    $null = Invoke-Recorder @('memory','edit',$sid,$note.id,'fix','Compare fixture output')
    $match = Invoke-Recorder @('memory','list',$sid,'--search','fixture')
    if ($match[0].id -ne $note.id) { throw 'Project search failed' }
    $null = Invoke-Recorder @('memory','delete',$sid,$note.id)
    $null = Invoke-Recorder @('capsule','export',$sid,$capsule)
    $index = Invoke-Recorder @('capsule','inspect',$capsule)
    if ($index.version -ne 1 -or (Get-Content -Raw $capsule) -match 'actual.txt|new private work') { throw 'Unsafe capsule' }
    $points = Invoke-Recorder @('recover','list',$sid)
    if ($points.points.Count -ne 1) { throw 'Expect only one content snapshot' }
    $preview = Invoke-Recorder @('recover','preview',$before.id,'actual.txt','--show')
    if (-not $preview.conflict -or $preview.current.text -ne 'new private work' -or $preview.snapshot.text -ne 'expected') {
        throw 'Bad recovery preview'
    }
    $result = Invoke-Recorder @('recover','apply',$before.id,'actual.txt','--token',$preview.token,'--confirm')
    if ([IO.File]::ReadAllText($target) -ne 'expected') { throw 'Recovery failed' }
    $safety = Invoke-Recorder @('recover','preview',$result.safety_point,'actual.txt','--show')
    if ($safety.snapshot.text -ne 'new private work') { throw 'Missing safety copy' }
    [ordered]@{directory=$base;session=$sid;before=$pass.status;after=$fail.status;findings=$evaluation.newly_recorded
        loops=$scan.possible_loops.kind;tools=$tools.name;capsule=$capsule;restored=$result.applied;safety_point=$result.safety_point} |
        ConvertTo-Json -Depth 4
} finally {
    if (-not $child.HasExited) {
        if ($sid) { & $bbr --json --data-dir $data session stop $sid | Out-Null }
        if (-not $child.WaitForExit(10000)) { $child.Kill(); $child.WaitForExit() }
    }
    $child.Dispose()
}
