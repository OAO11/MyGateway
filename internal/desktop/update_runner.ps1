function Get-UpdateHash([string]$Path) {
 $stream = [IO.File]::Open($Path,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
 $hash = [Security.Cryptography.SHA256]::Create()
 try { return [BitConverter]::ToString($hash.ComputeHash($stream)).Replace('-','').ToLowerInvariant() }
 finally { $stream.Dispose(); $hash.Dispose() }
}
function Assert-UpdatePath([string]$Path) {
 if (-not [IO.Path]::IsPathRooted($Path)) { throw 'Update path must be absolute' }
 $current = [IO.Path]::GetFullPath($Path)
 while ($current) {
  if (Test-Path -LiteralPath $current) {
   if ((Get-Item -LiteralPath $current -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Update path contains a symbolic link or junction' }
  }
  $current = [IO.Path]::GetDirectoryName($current)
 }
}
function Invoke-GatewayUpdate {
 param(
  [Parameter(Mandatory)][string]$Installer,
  [Parameter(Mandatory)][string]$InstallDir,
  [Parameter(Mandatory)][int]$ParentProcessId,
  [Parameter(Mandatory)][string]$ReadyPath,
  [Parameter(Mandatory)][string]$ResultPath,
  [string]$PayloadDir
 )
 $ErrorActionPreference = 'Stop'
 $executable = Join-Path $InstallDir 'MyGateway.exe'
 $logPath = Join-Path (Split-Path -Parent $ReadyPath) 'install.log'
 $parentExited = $false
 $replaced = $false
 $backup = $null
 $incoming = $null
 $phase = 'preparing'
 $lease = $null
 $appReady = $null
 $newApp = $null
 function Write-UpdateLog([string]$Message) {
  Add-Content -LiteralPath $logPath -Value ((Get-Date -Format o) + ' ' + $Message) -Encoding UTF8
 }
 function Save-UpdateResult([string]$Status, [string]$Message) {
  $json = @{status=$Status; error=$Message; logPath=$logPath} | ConvertTo-Json -Compress
  [IO.File]::WriteAllText($ResultPath, $json, (New-Object Text.UTF8Encoding($false)))
 }
 try {
  foreach ($path in @($Installer,$executable,$ReadyPath,$ResultPath,$logPath)) { Assert-UpdatePath $path }
  $leasePath = Join-Path (Split-Path -Parent $Installer) 'active.lock'
  Assert-UpdatePath $leasePath
  $lease = [IO.File]::Open($leasePath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::ReadWrite)
  if (-not (Test-Path -LiteralPath $Installer -PathType Leaf)) { throw 'Update package is missing' }
  if (-not (Test-Path -LiteralPath $executable -PathType Leaf)) { throw 'Installed application is missing' }
  if ($PayloadDir) {
   $payload = Join-Path $PayloadDir 'MyGateway.exe'
   $manifestPath = Join-Path $PayloadDir 'manifest.json'
   foreach ($path in @($payload,$manifestPath)) { Assert-UpdatePath $path }
   $manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
   if ($manifest.format -cne 'mygateway-exe-v1' -or $manifest.platform -cne 'windows-x86_64' -or $manifest.executable.name -cne 'MyGateway.exe' -or $manifest.version -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid program update manifest' }
   if ((Get-UpdateHash $payload) -ne $manifest.executable.sha256 -or (Get-Item -LiteralPath $payload).Length -ne $manifest.executable.size) { throw 'Program update checksum or size differs' }
   $newVersion = (Get-Item -LiteralPath $payload).VersionInfo.FileVersion
   $oldVersion = (Get-Item -LiteralPath $executable).VersionInfo.FileVersion
   if ($newVersion -ne ($manifest.version + '.0') -or ([version]$newVersion -lt [version]$oldVersion)) { throw 'Program version differs or would downgrade the installation' }
   $node = Join-Path $InstallDir 'runtime\node.exe'
   $webview = Join-Path $InstallDir 'runtime\webview2\msedgewebview2.exe'
   foreach ($path in @($node,$webview)) { Assert-UpdatePath $path }
   if ((Get-UpdateHash $node) -ne $manifest.runtime.node_sha256 -or (Get-Item -LiteralPath $webview).VersionInfo.FileVersion -ne $manifest.runtime.webview2_version) { throw 'Installed runtimes differ; repair using the full Setup in the existing directory without uninstalling' }
   $originalHash = (Get-UpdateHash $executable)
   $unique = [guid]::NewGuid().ToString('N')
   $incoming = Join-Path $InstallDir ('MyGateway.update-' + $unique + '.exe')
   $backup = Join-Path $InstallDir ('MyGateway.backup-' + $unique + '.exe')
   # Copy on the destination volume before acknowledging readiness. Access denied,
   # insufficient disk space, or incompatible runtimes never close the current app.
   Copy-Item -LiteralPath $payload -Destination $incoming
   if ((Get-UpdateHash $incoming) -ne $manifest.executable.sha256) { throw 'Staged program checksum differs' }
  } elseif ([IO.Path]::GetExtension($Installer) -ne '.exe') { throw 'Unsupported update package' }
  $parent = Get-Process -Id $ParentProcessId -ErrorAction Stop
  $null = $parent.Handle
  Write-UpdateLog 'Helper ready; waiting for the application to finish saving data and exit.'
  Save-UpdateResult 'pending' ''
  [IO.File]::WriteAllText($ReadyPath, 'ready')
  $phase = 'waiting'
  if (-not $parent.WaitForExit(120000)) { throw 'Application did not exit within 120 seconds; installation was not started' }
  $parentExited = $true
  $phase = 'installing'
  if ($PayloadDir) {
   foreach ($path in @($executable,$incoming,$backup)) { Assert-UpdatePath $path }
   if ((Get-UpdateHash $executable) -ne $originalHash) { throw 'Installed program changed while waiting; update cancelled' }
   Write-UpdateLog 'Replacing only MyGateway.exe; keeping runtimes and all user data.'
   [IO.File]::Replace($incoming,$executable,$backup)
   $replaced = $true
   if ((Get-UpdateHash $executable) -ne $manifest.executable.sha256) { throw 'Installed program checksum differs' }
  } else {
   Write-UpdateLog 'Installing runtime upgrade into the existing application directory.'
   $setup = Start-Process -FilePath $Installer -ArgumentList ('/S /D=' + $InstallDir) -WorkingDirectory $InstallDir -WindowStyle Hidden -PassThru
   $null = $setup.Handle
   $setup.WaitForExit()
   if ($setup.ExitCode -ne 0) { throw ('Setup failed with exit code ' + $setup.ExitCode) }
  }
  $phase = 'restarting'
  $nonce = [guid]::NewGuid().ToString('N')
  $appReady = [Threading.EventWaitHandle]::new($false,[Threading.EventResetMode]::ManualReset,('Local\MyGateway.UpdateReady.' + $nonce))
  Write-UpdateLog 'Waiting for the updated application and its first frontend snapshot.'
  $newApp = Start-Process -FilePath $executable -ArgumentList ('--update-ready=' + $nonce) -WorkingDirectory $InstallDir -WindowStyle Normal -PassThru
  $deadline = [DateTime]::UtcNow.AddSeconds(90)
  while (-not $appReady.WaitOne(150)) {
   if ($newApp.HasExited) { throw ('Updated application exited before readiness: ' + $newApp.ExitCode) }
   if ([DateTime]::UtcNow -ge $deadline) { throw 'Updated application did not acknowledge readiness within 90 seconds' }
  }
  if ($newApp.HasExited) { throw 'Updated application exited during startup' }
  Save-UpdateResult 'success' ''
  if ($PayloadDir) {
   # Registration is cosmetic; failure here must not roll back a running new app.
   try {
    $registration = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\MyGatewayGo'
    $entry = Get-ItemProperty -LiteralPath $registration -ErrorAction SilentlyContinue
    if ($entry -and $entry.InstallLocation -eq $InstallDir) { Set-ItemProperty -LiteralPath $registration -Name DisplayVersion -Value $manifest.version }
   } catch { Write-UpdateLog ('Version registration: ' + $_.Exception.Message) }
   try { Remove-Item -LiteralPath $backup -Force } catch { Write-UpdateLog ('Old executable retained: ' + $_.Exception.Message) }
  }
 } catch {
  $message = $phase + ': ' + $_.Exception.Message
  if ($newApp -and -not $newApp.HasExited) {
   try { $newApp.Kill(); if (-not $newApp.WaitForExit(10000)) { throw 'Timed out stopping the failed update' } }
   catch { $message += '; stop failed: ' + $_.Exception.Message }
  }
  if ($replaced) {
   try {
    Assert-UpdatePath $backup
    Assert-UpdatePath $executable
    [IO.File]::Replace($backup,$executable,[NullString]::Value)
    Write-UpdateLog 'Restored the previous executable.'
   } catch { $message += '; rollback failed: ' + $_.Exception.Message }
  }
  try { Write-UpdateLog $message; Save-UpdateResult 'error' $message } catch { }
  if ($parentExited -and ($phase -ne 'restarting' -or $replaced)) {
   try { Start-Process -FilePath $executable -WorkingDirectory $InstallDir -WindowStyle Normal | Out-Null } catch {
    try { Write-UpdateLog ('Reopen failed: ' + $_.Exception.Message) } catch { }
   }
  }
  throw $message
 } finally {
  if ($newApp) { $newApp.Dispose() }
  if ($appReady) { $appReady.Dispose() }
  if ($incoming -and (Test-Path -LiteralPath $incoming)) {
   try { Assert-UpdatePath $incoming; Remove-Item -LiteralPath $incoming -Force } catch { }
  }
  if ($lease) { $lease.Dispose() }
 }
}
