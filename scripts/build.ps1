param([switch]$Setup,[string]$NsisPath,[switch]$SkipNpmCi)
$ErrorActionPreference = 'Stop'
$buildRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $buildRoot
function Invoke-Checked([string]$Executable,[string[]]$Arguments) {
 & $Executable @Arguments
 if ($LASTEXITCODE -ne 0) { throw "$Executable failed with exit code $LASTEXITCODE" }
}
New-Item -ItemType Directory -Force build\bin\runtime,build\cache,release | Out-Null
$version = (Get-Content -LiteralPath frontend/package.json -Raw | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid frontend package version' }
if (-not $SkipNpmCi) { Invoke-Checked 'npm.cmd' @('ci','--prefix','frontend','--no-audit','--no-fund') }
Invoke-Checked 'npm.cmd' @('test','--prefix','frontend')
Invoke-Checked 'npm.cmd' @('run','build','--prefix','frontend')
Invoke-Checked 'go' @('test','./...')
Invoke-Checked 'go' @('vet','./...')
$wailsCommand = Get-Command wails3 -ErrorAction SilentlyContinue
$wailsPath = if ($wailsCommand) { $wailsCommand.Source } else { Join-Path ((& go env GOPATH).Trim()) 'bin\wails3.exe' }
if (-not (Test-Path -LiteralPath $wailsPath)) { throw 'Install Wails CLI: go install github.com/wailsapp/wails/v3/cmd/wails3@v3.1.0' }
Invoke-Checked $wailsPath @('generate','syso','-arch','amd64','-icon','frontend/public/assets/icon.ico','-info','packaging/windows/info.json','-manifest','packaging/windows/app.manifest','-out','resource_windows_amd64.syso')
Invoke-Checked 'go' @('build','-tags','production','-trimpath','-ldflags',"-s -w -H windowsgui -X main.version=$version",'-o','build/bin/MyGateway.exe','.')
$updateRuntime = Get-Content -LiteralPath internal/updatepack/runtime.json -Raw | ConvertFrom-Json
$nodeVersion = $updateRuntime.node_version
$nodeHash = $updateRuntime.node_sha256
$nodeDestination = Join-Path $buildRoot 'build\bin\runtime\node.exe'
$nodeInstalled = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not (Test-Path -LiteralPath $nodeDestination) -or (Get-FileHash -LiteralPath $nodeDestination -Algorithm SHA256).Hash -ne $nodeHash) {
 if ($nodeInstalled -and (Get-FileHash -LiteralPath $nodeInstalled -Algorithm SHA256).Hash -eq $nodeHash) { Copy-Item -LiteralPath $nodeInstalled -Destination $nodeDestination }
 else { Invoke-WebRequest -UseBasicParsing "https://nodejs.org/dist/v$nodeVersion/win-x64/node.exe" -OutFile $nodeDestination }
}
if ((Get-FileHash -LiteralPath $nodeDestination -Algorithm SHA256).Hash -ne $nodeHash) { throw 'Node.js runtime SHA-256 mismatch' }
$licenseFile = Join-Path $buildRoot 'build\bin\runtime\LICENSE.node.txt'
if (-not (Test-Path -LiteralPath $licenseFile)) { Invoke-WebRequest -UseBasicParsing "https://raw.githubusercontent.com/nodejs/node/v$nodeVersion/LICENSE" -OutFile $licenseFile }
Copy-Item -LiteralPath LICENSE,README.md -Destination build\bin
& (Join-Path $PSScriptRoot 'prepare-webview2.ps1')
Invoke-Checked 'node' @('scripts/third-party-notices.mjs')
$exeInfo = (Get-Item -LiteralPath build\bin\MyGateway.exe).VersionInfo
if ($exeInfo.FileVersion -ne "$version.0") { throw 'EXE version resource verification failed' }
$executable = Join-Path $buildRoot 'build\bin\MyGateway.exe'
$versionStart = [System.Diagnostics.ProcessStartInfo]::new($executable)
$versionStart.ArgumentList.Add('--version')
$versionStart.UseShellExecute = $false
$versionStart.CreateNoWindow = $true
$versionStart.RedirectStandardOutput = $true
$versionStart.RedirectStandardError = $true
$versionProcess = [System.Diagnostics.Process]::Start($versionStart)
try {
 $reportedVersion = $versionProcess.StandardOutput.ReadToEnd().Trim()
 $versionError = $versionProcess.StandardError.ReadToEnd()
 $versionProcess.WaitForExit()
 if ($versionProcess.ExitCode -ne 0 -or $reportedVersion -cne "My Gateway $version") { throw "EXE application version verification failed: $versionError" }
} finally { $versionProcess.Dispose() }
if ($Setup) {
 if (-not $NsisPath) {
  $nsisCommand = Get-Command makensis -ErrorAction SilentlyContinue
  if ($nsisCommand) { $NsisPath = $nsisCommand.Source }
  else {
   $candidates = @("${env:ProgramFiles(x86)}\NSIS\makensis.exe", "$env:ProgramFiles\NSIS\makensis.exe")
   $NsisPath = $candidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
  }
 }
 if (-not $NsisPath -or -not (Test-Path -LiteralPath $NsisPath)) { throw 'NSIS 3 not found; supply -NsisPath' }
 # Some distributions ship a GUI launcher at the root. Invoke the console compiler
 # and require its final byte count before checksumming or publishing the installer.
 $console = Join-Path (Split-Path -Parent (Resolve-Path -LiteralPath $NsisPath).Path) 'Bin\makensis.exe'
 if (Test-Path -LiteralPath $console -PathType Leaf) { $NsisPath = $console }
 $log = Join-Path $buildRoot 'build/cache/setup-build.log'
 & $NsisPath "/DVERSION=$version" '/INPUTCHARSET' 'UTF8' '/V3' 'packaging/windows/installer.nsi' | Tee-Object -FilePath $log
 if ($LASTEXITCODE -ne 0) { throw "NSIS build failed: $LASTEXITCODE" }
 $size = Select-String -LiteralPath $log -Pattern '^Total size:\s+(\d+)\s+/' | Select-Object -Last 1
 $setup = Get-Item -LiteralPath (Join-Path $buildRoot "release/My-Gateway-Setup-$version-win-x64.exe")
 if (-not $size -or [long]$size.Matches[0].Groups[1].Value -ne $setup.Length) { throw 'Setup is incomplete; no update manifest was generated' }
 & (Join-Path $PSScriptRoot 'build-update.ps1') -Version $version
}
Write-Output "Built: $buildRoot\build\bin\MyGateway.exe"
