$ErrorActionPreference = 'Stop'
$runtimeRoot = Split-Path -Parent $PSScriptRoot
$runtimeInfo = Get-Content -LiteralPath (Join-Path $runtimeRoot 'packaging\windows\webview2.json') -Raw | ConvertFrom-Json
$version = $runtimeInfo.version
if ($version -notmatch '^\d+\.\d+\.\d+\.\d+$' -or $runtimeInfo.architecture -ne 'x64') { throw 'Invalid pinned WebView2 runtime metadata' }
$cacheRoot = Join-Path $runtimeRoot 'build\cache'
$cabPath = Join-Path $cacheRoot "Microsoft.WebView2.FixedVersionRuntime.$version.x64.cab"
$stageRoot = Join-Path $cacheRoot "webview2-$version"
$sourceRoot = Join-Path $stageRoot "Microsoft.WebView2.FixedVersionRuntime.$version.x64"
$destination = Join-Path $runtimeRoot 'build\bin\runtime\webview2'
New-Item -ItemType Directory -Path $cacheRoot,$destination -Force | Out-Null
if (-not (Test-Path -LiteralPath $cabPath)) {
 Write-Output "Downloading pinned Microsoft WebView2 $version..."
 $ProgressPreference = 'SilentlyContinue'
 Invoke-WebRequest -UseBasicParsing $runtimeInfo.url -OutFile $cabPath
}
if ((Get-FileHash -LiteralPath $cabPath -Algorithm SHA256).Hash -ne $runtimeInfo.sha256) { throw 'WebView2 archive SHA-256 mismatch; cached archive retained for inspection' }
if (-not (Test-Path -LiteralPath (Join-Path $sourceRoot 'msedgewebview2.exe'))) {
 New-Item -ItemType Directory -Path $stageRoot -Force | Out-Null
 & expand.exe $cabPath '-F:*' $stageRoot *> (Join-Path $cacheRoot 'webview2-expand.log')
 if ($LASTEXITCODE -ne 0) { throw 'WebView2 archive extraction failed' }
}
$runtimeExe = Join-Path $sourceRoot 'msedgewebview2.exe'
foreach ($file in @($runtimeExe,(Join-Path $sourceRoot 'msedge.dll'))) {
 $signature = Get-AuthenticodeSignature -LiteralPath $file
 if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'Microsoft Corporation') { throw "WebView2 Microsoft signature invalid: $file" }
}
if ((Get-Item -LiteralPath $runtimeExe).VersionInfo.FileVersion -ne $version) { throw 'Pinned WebView2 version differs from signed runtime' }
$files = @(Get-ChildItem -LiteralPath $sourceRoot -File -Recurse | Sort-Object FullName)
$manifestFiles = [Collections.Generic.List[object]]::new()
$installLines = [Collections.Generic.List[string]]::new()
$deleteLines = [Collections.Generic.List[string]]::new()
$directories = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
$installLines.Add('!macro InstallWebView2')
$deleteLines.Add('!macro UninstallWebView2')
foreach ($file in $files) {
 $relative = $file.FullName.Substring($sourceRoot.Length + 1)
 if ($relative.Contains('..') -or $relative.Contains('"') -or $relative.Contains('$') -or $file.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected WebView2 archive path' }
 $targetFile = Join-Path $destination $relative
 $relativeDirectory = Split-Path -Parent $relative
 if ($relativeDirectory) { New-Item -ItemType Directory -Path (Split-Path -Parent $targetFile) -Force | Out-Null }
 Copy-Item -LiteralPath $file.FullName -Destination $targetFile -Force
 $hash = (Get-FileHash -LiteralPath $targetFile -Algorithm SHA256).Hash.ToLowerInvariant()
 $manifestFiles.Add([ordered]@{ Path = $relative.Replace('\','/'); SHA256 = $hash; Bytes = $file.Length })
 $outPath = '$INSTDIR\runtime\webview2' + $(if ($relativeDirectory) { '\' + $relativeDirectory } else { '' })
 $installLines.Add(' SetOutPath "' + $outPath + '"')
 $installLines.Add(' File "' + $targetFile + '"')
 $deleteLines.Add(' Delete "$INSTDIR\runtime\webview2\' + $relative + '"')
 while ($relativeDirectory) { $null = $directories.Add($relativeDirectory); $relativeDirectory = Split-Path -Parent $relativeDirectory }
}
$installLines.Add('!macroend')
foreach ($dir in @($directories | Sort-Object Length -Descending)) { $deleteLines.Add(' RMDir "$INSTDIR\runtime\webview2\' + $dir + '"') }
$deleteLines.Add(' RMDir "$INSTDIR\runtime\webview2"')
$deleteLines.Add('!macroend')
[IO.File]::WriteAllLines((Join-Path $cacheRoot 'webview2-payload.nsh'), @($installLines) + @($deleteLines), [Text.UTF8Encoding]::new($false))
[ordered]@{ Version = $version; ArchiveSHA256 = $runtimeInfo.sha256; Files = @($manifestFiles) } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $runtimeRoot 'build\bin\runtime\webview2-manifest.json') -Encoding utf8
Write-Output "Bundled Microsoft WebView2 $version ($($files.Count) archive files)"
