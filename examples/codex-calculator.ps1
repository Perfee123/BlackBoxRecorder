#requires -Version 7.0
# Opt-in live test. Uses the installed Codex CLI and its existing sign-in.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$workspace = Split-Path $PSScriptRoot -Parent
$bbr = (Resolve-Path (Join-Path $workspace 'target/debug/bbr.exe')).Path
$lab = (Resolve-Path (Join-Path $workspace 'target/debug/examples/lab.exe')).Path
$python = (Get-Command python.exe -CommandType Application | Select-Object -First 1).Source
$codex = (Get-Command codex.cmd -CommandType Application | Select-Object -First 1).Source
$demo = Join-Path ([IO.Path]::GetTempPath()) ('bbr-calculator-' + [guid]::NewGuid())
$project = Join-Path $demo 'calculator'
$store = Join-Path $demo 'recordings'
$raw = Join-Path $demo 'codex.jsonl'
[void][IO.Directory]::CreateDirectory($project)
Write-Host "Calculator evidence directory: $demo"

function Invoke-Bbr([string[]]$Arguments, [int]$ExpectedExit = 0) {
    $output = & $bbr --json --data-dir $store @Arguments
    if ($LASTEXITCODE -ne $ExpectedExit) { throw "bbr $($Arguments[0]) exited with $LASTEXITCODE (expected $ExpectedExit)" }
    ConvertFrom-Json -InputObject ($output -join "`n") -NoEnumerate
}

function Start-Bbr([string[]]$Arguments, [bool]$ReadDiagnostics = $false) {
    $info = [Diagnostics.ProcessStartInfo]::new($bbr)
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $ReadDiagnostics
    foreach ($arg in (@('--json','--data-dir', $store) + $Arguments)) { $info.ArgumentList.Add($arg) }
    [Diagnostics.Process]::Start($info)
}

function Read-ReadyLine($Reader) {
    $read = $Reader.ReadLineAsync()
    if (-not $read.Wait(20000) -or -not $read.Result) { throw 'Recorder or gateway failed to become ready' }
    $read.Result
}

[IO.File]::WriteAllText((Join-Path $project 'calculator.py'), @'
def add(left, right):
    return left - right


def multiply(left, right):
    return left * right
'@)
$testPath = Join-Path $project 'test_calculator.py'
[IO.File]::WriteAllText($testPath, @'
import unittest
from calculator import add, multiply


class CalculatorTests(unittest.TestCase):
    def test_add(self):
        self.assertEqual(add(5, 3), 8)

    def test_negative_add(self):
        self.assertEqual(add(-2, 3), 1)

    def test_multiply(self):
        self.assertEqual(multiply(3, 4), 12)
'@)
$testHash = (Get-FileHash -LiteralPath $testPath).Hash
git -C $project init --quiet
if ($LASTEXITCODE -ne 0) { throw 'Temporary Git initialization failed' }
$tokenName = 'BBR_CALCULATOR_FIXTURE_TOKEN'
$priorToken = [Environment]::GetEnvironmentVariable($tokenName, 'Process')
$token = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
[Environment]::SetEnvironmentVariable($tokenName, $token, 'Process')
$recorder = $null
$gateway = $null
$sid = $null
try {
    $recorder = Start-Bbr @('session','start','--project',$project,'--client','codex')
    $sid = (Read-ReadyLine $recorder.StandardOutput | ConvertFrom-Json).id
    $before = Invoke-Bbr @('checkpoint','create',$sid,'--snapshot')
    $test = @('verify',$sid,'--capture-output','--record-args','--',$python,'-B','-m','unittest','-v')
    $failing = Invoke-Bbr $test 1
    if ($failing.status -ne 'failed') { throw 'Baseline did not record failing tests' }
    $config = @{id='lab';display_name='Calculator fixture';timeout_ms=5000;transport=@{type='stdio';executable=$lab;cwd=$project}}
    $configFile = Join-Path $demo 'lab.json'
    [IO.File]::WriteAllText($configFile, ($config | ConvertTo-Json -Depth 5))
    $null = Invoke-Bbr @('mcp','add',$configFile)
    $gateway = Start-Bbr @('mcp','start',$sid,'--server','lab','--listen','127.0.0.1:0','--token-env',$tokenName) $true
    $ready = Read-ReadyLine $gateway.StandardError
    if ($ready -notmatch '(http://127\.0\.0\.1:\d+/mcp)$') { throw 'Missing local gateway address' }
    $url = $Matches[1]
    $prompt = 'Work only in this temporary calculator project. Call lab__echo on the bbr MCP server once with text calculator-integration. Inspect the failing Python unittest cases, fix calculator.py, and run python -B -m unittest -v. Preserve test_calculator.py. Do not use Git to change the index, history or branches.'
    $arguments = @('exec','--ephemeral','--ignore-user-config','--ignore-rules','--no-subagents','--skip-git-repo-check',
        '--approve-for-me','--json','-C',$project,
        '-c',"mcp_servers.bbr.url=$url",'-c',"mcp_servers.bbr.bearer_token_env_var=$tokenName",'-c','mcp_servers.bbr.required=true',
        '-c',"mcp_servers.bbr.enabled_tools=['lab__echo']",'-c','mcp_servers.bbr.tools.lab__echo.approval_mode=approve',$prompt)
    $writer = [IO.StreamWriter]::new($raw, $false, [Text.UTF8Encoding]::new($false))
    Write-Host "Running Codex against the temporary calculator (session $sid)"
    Push-Location $project
    try {
        & $codex @arguments 2> (Join-Path $demo 'codex.stderr') | ForEach-Object { $writer.WriteLine($_); $writer.Flush() }
        $codexExit = $LASTEXITCODE
    } finally { Pop-Location; $writer.Dispose() }
    $imported = Get-Content -LiteralPath $raw -Encoding utf8 | & $bbr --json --data-dir $store client codex-import $sid
    if ($LASTEXITCODE -ne 0) { throw 'Codex JSONL import failed' }
    $after = Invoke-Bbr @('checkpoint','create',$sid,'--snapshot')
    $diff = Invoke-Bbr @('checkpoint','diff',$before.id,$after.id)
    if ($codexExit -ne 0) { throw "Codex exited with $codexExit. See $raw and codex.stderr." }
    if ((Get-FileHash -LiteralPath $testPath).Hash -ne $testHash) { throw 'Codex altered the tests' }
    $passing = Invoke-Bbr $test
    $null = Invoke-Bbr @('session','stop',$sid)
    if (-not $recorder.WaitForExit(20000) -or $recorder.ExitCode -ne 0) { throw 'Recorder shutdown failed' }
    if (-not $gateway.WaitForExit(20000) -or $gateway.ExitCode -ne 0) { throw 'Gateway shutdown failed' }
    $history = Invoke-Bbr @('events','list',$sid,'--limit','5000')
    $saved = Invoke-Bbr @('session','inspect',$sid)
    $routed = @($history | Where-Object { $_.kind -eq 'mcp.tool_response' -and $_.metadata.tool -eq 'echo' })
    $edits = @($history | Where-Object { $_.kind -eq 'file.modified' -and $_.metadata.path -eq 'calculator.py' })
    if ($diff.path -notcontains 'calculator.py' -or -not $edits.Count -or -not $routed.Count -or
        $history.kind -notcontains 'client.turn_completed' -or $saved.status -ne 'stopped') { throw 'Missing persisted integration evidence' }
    [ordered]@{session=$sid;directory=$demo;status=$saved.status;baseline_checkpoint=$before.id;final_checkpoint=$after.id
        before_exit=$failing.exit_code;after_exit=$passing.exit_code;changed_paths=@($diff.path);unchanged_tests=$true
        filesystem_edits=$edits.Count;routed_echoes=$routed.Count;codex_import=($imported | ConvertFrom-Json);events=$history.Count} | ConvertTo-Json -Depth 5
} finally {
    try {
        if ($sid -and $recorder -and -not $recorder.HasExited) { $null = Invoke-Bbr @('session','stop',$sid) }
    } finally {
        foreach ($child in @($gateway,$recorder)) {
            if ($child) {
                if (-not $child.WaitForExit(10000)) { $child.Kill(); $child.WaitForExit() }
                $child.Dispose()
            }
        }
        [Environment]::SetEnvironmentVariable($tokenName, $priorToken, 'Process')
    }
}
