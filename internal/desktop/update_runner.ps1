function Invoke-GatewayUpdate {
 param(
  [Parameter(Mandatory)][string]$Installer,
  [Parameter(Mandatory)][string]$InstallDir,
  [Parameter(Mandatory)][int]$ParentProcessId,
  [Parameter(Mandatory)][string]$ReadyPath,
  [Parameter(Mandatory)][string]$ResultPath
 )
 $ErrorActionPreference = 'Stop'
 $executable = Join-Path $InstallDir 'MyGateway.exe'
 $logPath = Join-Path (Split-Path -Parent $ReadyPath) 'install.log'
 $parentExited = $false
 $phase = 'preparing'
 function Write-UpdateLog([string]$Message) {
  Add-Content -LiteralPath $logPath -Value ((Get-Date -Format o) + ' ' + $Message) -Encoding UTF8
 }
 function Save-UpdateResult([string]$Status, [string]$Message) {
  $json = @{status=$Status; error=$Message; logPath=$logPath} | ConvertTo-Json -Compress
  [IO.File]::WriteAllText($ResultPath, $json, (New-Object Text.UTF8Encoding($false)))
 }
 try {
  if (-not (Test-Path -LiteralPath $Installer -PathType Leaf)) { throw 'Update installer is missing' }
  if (-not (Test-Path -LiteralPath $executable -PathType Leaf)) { throw 'Installed application is missing' }
  $parent = Get-Process -Id $ParentProcessId -ErrorAction Stop
  # Capture the handle before acknowledging readiness, so exit cannot race PID reuse.
  $null = $parent.Handle
  Write-UpdateLog 'Helper ready; waiting for the application to finish saving data and exit.'
  Save-UpdateResult 'pending' ''
  [IO.File]::WriteAllText($ReadyPath, 'ready')
  $phase = 'waiting'
  if (-not $parent.WaitForExit(120000)) { throw 'Application did not exit within 120 seconds; installation was not started' }
  $parentExited = $true
  $phase = 'installing'
  Write-UpdateLog 'Installing into the existing application directory.'
  # NSIS consumes the entire unquoted remainder after /D, including spaces.
  # Pass a single argument string; /D must be last. No shell interprets the path.
  $setup = Start-Process -FilePath $Installer -ArgumentList ('/S /D=' + $InstallDir) -WorkingDirectory $InstallDir -WindowStyle Hidden -PassThru
  $null = $setup.Handle
  $setup.WaitForExit()
  if ($setup.ExitCode -ne 0) { throw ('Setup failed with exit code ' + $setup.ExitCode) }
  $phase = 'restarting'
  Write-UpdateLog 'Setup succeeded; reopening the application.'
  Save-UpdateResult 'success' ''
  Start-Process -FilePath $executable -WorkingDirectory $InstallDir -WindowStyle Normal | Out-Null
 } catch {
  $message = $phase + ': ' + $_.Exception.Message
  try { Write-UpdateLog $message; Save-UpdateResult 'error' $message } catch { }
  # Installation failures remain visible in Settings after reopening the old app.
  if ($parentExited -and $phase -ne 'restarting') {
   try { Start-Process -FilePath $executable -WorkingDirectory $InstallDir -WindowStyle Normal | Out-Null } catch {
    try { Write-UpdateLog ('Reopen failed: ' + $_.Exception.Message) } catch { }
   }
  }
  throw $message
 }
}
