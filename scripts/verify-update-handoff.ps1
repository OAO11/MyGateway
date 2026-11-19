param(
 [Parameter(Mandatory)][string]$SetupPath,
 [Parameter(Mandatory)][string]$InstallDir,
 [Parameter(Mandatory)][string]$ExpectedVersion
)
$ErrorActionPreference = 'Stop'
$SetupPath = (Resolve-Path -LiteralPath $SetupPath).Path
$InstallDir = (Resolve-Path -LiteralPath $InstallDir).Path
$runRoot = Join-Path $env:RUNNER_TEMP ('My Gateway update handoff ' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $runRoot | Out-Null
$exe = Join-Path $InstallDir 'MyGateway.exe'
$expectedExeHash = (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash
$parentReady = Join-Path $runRoot 'parent.ready'
$exitSignal = Join-Path $runRoot 'parent.exit'
$ready = Join-Path $runRoot 'helper.ready'
$result = Join-Path $runRoot 'update-result.json'
$versionOutput = Join-Path $runRoot 'restarted-version.txt'
$pidOutput = Join-Path $runRoot 'restarted-pid.txt'
$runnerSource = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../internal/desktop/update_runner.ps1')).Path
function Quote-PS([string]$Value) { return "'" + $Value.Replace("'", "''") + "'" }
function Wait-File([string]$Path, [int]$Seconds=30) {
 $deadline = [DateTime]::UtcNow.AddSeconds($Seconds)
 while (-not (Test-Path -LiteralPath $Path)) {
  if ([DateTime]::UtcNow -ge $deadline) { throw "Timed out waiting for $Path" }
  Start-Sleep -Milliseconds 100
 }
}
# Hold the installed executable open in a separate process until the helper is
# ready. A fixed-delay installer would fail if it runs before this process exits.
$parentCode = @"
`$ErrorActionPreference='Stop'
`$locked=[IO.File]::Open($(Quote-PS $exe),'Open','ReadWrite','None')
[IO.File]::WriteAllText($(Quote-PS $parentReady),'ready')
`$deadline=[DateTime]::UtcNow.AddSeconds(60)
while (-not [IO.File]::Exists($(Quote-PS $exitSignal))) {
 if ([DateTime]::UtcNow -gt `$deadline) { exit 2 }
 Start-Sleep -Milliseconds 100
}
`$locked.Dispose()
"@
$encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($parentCode))
$parent = Start-Process powershell.exe -ArgumentList @('-NoProfile','-NonInteractive','-EncodedCommand',$encoded) -WindowStyle Hidden -PassThru
try {
 Wait-File $parentReady
 # Start the actual UI with a disposable profile; the original installation's
 # client configuration and data are not used by acceptance.
 $helperCode = @"
`$ErrorActionPreference='Stop'
. $(Quote-PS $runnerSource)
function Start-Process {
 param(`$FilePath,`$ArgumentList,`$WorkingDirectory,`$WindowStyle,[switch]`$PassThru)
 if (`$FilePath -eq $(Quote-PS $exe)) {
  `$app=Microsoft.PowerShell.Management\Start-Process -FilePath `$FilePath -ArgumentList '--version' -WorkingDirectory `$WorkingDirectory -WindowStyle Hidden -Wait -PassThru -RedirectStandardOutput $(Quote-PS $versionOutput)
  if (`$app.ExitCode -ne 0) { throw 'Updated application failed to start' }
  if (`$PassThru) {
   `$env:MY_GATEWAY_TEST_DATA=$(Quote-PS (Join-Path $runRoot 'isolated-profile'))
   `$ui=Microsoft.PowerShell.Management\Start-Process -FilePath `$FilePath -ArgumentList @(`$ArgumentList,'--hidden') -WorkingDirectory `$WorkingDirectory -WindowStyle Hidden -PassThru
   [IO.File]::WriteAllText($(Quote-PS $pidOutput),[string]`$ui.Id)
   return `$ui
  }
 } else {
  Microsoft.PowerShell.Management\Start-Process @PSBoundParameters
 }
}
Invoke-GatewayUpdate -Installer $(Quote-PS $SetupPath) -InstallDir $(Quote-PS $InstallDir) -ParentProcessId $($parent.Id) -ReadyPath $(Quote-PS $ready) -ResultPath $(Quote-PS $result)
"@
 $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($helperCode))
 $helper = Start-Process powershell.exe -ArgumentList @('-NoProfile','-NonInteractive','-EncodedCommand',$encoded) -WindowStyle Hidden -PassThru
 $null = $helper.Handle
 Wait-File $ready
 Start-Sleep -Seconds 2
 if ($parent.HasExited -or $helper.HasExited) { throw 'Update helper failed to wait for the running application' }
 if ((Get-Content -LiteralPath $result -Raw | ConvertFrom-Json).status -ne 'pending') { throw 'Setup started before application exit' }
 [IO.File]::WriteAllText($exitSignal,'exit')
 if (-not $helper.WaitForExit(240000)) { throw 'Update helper did not finish' }
 if ($helper.ExitCode -ne 0) { throw ('Update helper failed: ' + (Get-Content -LiteralPath (Join-Path $runRoot 'install.log') -Raw)) }
 if ((Get-Content -LiteralPath $result -Raw | ConvertFrom-Json).status -ne 'success') { throw 'Update result was not successful' }
 if ((Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash -ne $expectedExeHash) { throw 'Installed EXE checksum differs' }
 if ((Get-Content -LiteralPath $versionOutput -Raw).Trim() -ne "My Gateway $ExpectedVersion") { throw 'Updated application did not relaunch with the expected version' }
 Write-Output 'Production update helper waited for process exit, installed into the existing directory and relaunched the updated executable.'
} finally {
 if (Test-Path -LiteralPath $pidOutput) {
  $ui=Get-Process -Id ([int][IO.File]::ReadAllText($pidOutput)) -ErrorAction SilentlyContinue
  if ($ui -and $ui.Path -eq $exe) { $ui.Kill(); $null=$ui.WaitForExit(10000); $ui.Dispose() }
 }
 if (-not $parent.HasExited) { [IO.File]::WriteAllText($exitSignal,'exit'); $null=$parent.WaitForExit(5000) }
 if ($helper -and -not $helper.HasExited) { Stop-Process -Id $helper.Id }
}
