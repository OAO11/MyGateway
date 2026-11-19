param([Parameter(Mandatory)][string]$Version)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$runtime = Get-Content -LiteralPath (Join-Path $root 'internal/updatepack/runtime.json') -Raw | ConvertFrom-Json
$exe = Join-Path $root 'build/bin/MyGateway.exe'
$release = Join-Path $root 'release'
if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid update version' }
$compileLog = Join-Path $root 'build/cache/setup-build.log'
$size = Select-String -LiteralPath $compileLog -Pattern '^Total size:\s+(\d+)\s+/' | Select-Object -Last 1
$installerFile = Get-Item -LiteralPath (Join-Path $release "My-Gateway-Setup-$Version-win-x64.exe")
if (-not $size -or [long]$size.Matches[0].Groups[1].Value -ne $installerFile.Length -or $installerFile.VersionInfo.FileVersion -ne "$Version.0") { throw 'Setup is incomplete or has a different version; no update manifest was generated' }
if ((Get-FileHash -LiteralPath (Join-Path $root 'build/bin/runtime/node.exe') -Algorithm SHA256).Hash -ne $runtime.node_sha256) { throw 'Update runtime contract differs from bundled Node.js' }
if ((Get-Item -LiteralPath (Join-Path $root 'build/bin/runtime/webview2/msedgewebview2.exe')).VersionInfo.FileVersion -ne $runtime.webview2_version) { throw 'Update runtime contract differs from bundled WebView2' }
$stage = Join-Path $root ('build/cache/update-payload-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $stage | Out-Null
Copy-Item -LiteralPath $exe -Destination (Join-Path $stage 'MyGateway.exe')
$manifest = [ordered]@{
 format='mygateway-exe-v1'; version=$Version; platform='windows-x86_64'
 runtime=@{node_sha256=$runtime.node_sha256; webview2_version=$runtime.webview2_version}
 executable=@{name='MyGateway.exe'; size=(Get-Item -LiteralPath $exe).Length; sha256=(Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash.ToLowerInvariant()}
}
[IO.File]::WriteAllText((Join-Path $stage 'manifest.json'), ($manifest | ConvertTo-Json -Depth 6), [Text.UTF8Encoding]::new($false))
$packageName = "My-Gateway-Update-$Version-win-x64.zip"
$package = Join-Path $release $packageName
Add-Type -AssemblyName System.IO.Compression.FileSystem
[IO.Compression.ZipFile]::CreateFromDirectory($stage,$package,[IO.Compression.CompressionLevel]::Optimal,$false)
$latest = [ordered]@{
 version=$Version
 notes="My Gateway $Version - program update; existing providers, scripts, statistics and logs are preserved."
 pub_date=[DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')
 platforms=@{'windows-x86_64'=@{
  url="https://github.com/OAO11/MyGateway/releases/download/v$Version/$packageName"
  sha256=(Get-FileHash -LiteralPath $package -Algorithm SHA256).Hash.ToLowerInvariant()
  size=(Get-Item -LiteralPath $package).Length
  format='mygateway-exe-v1'
  runtime=$manifest.runtime
 }}
}
[IO.File]::WriteAllText((Join-Path $release 'latest.json'),($latest | ConvertTo-Json -Depth 6),[Text.UTF8Encoding]::new($false))
$checksums = foreach ($name in @("My-Gateway-Setup-$Version-win-x64.exe",$packageName,'latest.json')) {
 $hash = (Get-FileHash -LiteralPath (Join-Path $release $name) -Algorithm SHA256).Hash.ToLowerInvariant()
 "$hash  $name"
}
$checksums | Set-Content -LiteralPath (Join-Path $release 'SHA256SUMS.txt') -Encoding ascii
Write-Output "Program update: $packageName ($((Get-Item -LiteralPath $package).Length) bytes); latest.json generated."
