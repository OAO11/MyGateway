param(
 [Parameter(Mandatory=$true)][string]$SetupPath,
 [string]$WorkingDirectory = $env:RUNNER_TEMP
)
$ErrorActionPreference = 'Stop'
$SetupPath = (Resolve-Path -LiteralPath $SetupPath).Path
if (-not $WorkingDirectory) { $WorkingDirectory = [IO.Path]::GetTempPath() }
$workingRoot = (Resolve-Path -LiteralPath $WorkingDirectory).ProviderPath
$runName = 'MyGateway-directory-check-' + [guid]::NewGuid().ToString('N')
$runRoot = Join-Path $workingRoot $runName
New-Item -ItemType Directory -Path $runRoot | Out-Null
[IO.File]::WriteAllText((Join-Path $runRoot 'unrelated-file.txt'), 'Keep files in the selected parent directory.')
if (-not ('InstallerDirectoryWindows' -as [type])) {
 Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class InstallerDirectoryWindows {
 public delegate bool EnumProc(IntPtr window, IntPtr state);
 [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc callback, IntPtr state);
 [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, EnumProc callback, IntPtr state);
 [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
 [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassNameW(IntPtr window, StringBuilder name, int size);
 [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr parent, int id);
 [DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
 [DllImport("user32.dll", CharSet=CharSet.Unicode, EntryPoint="SendMessageTimeoutW")]
 static extern IntPtr SendText(IntPtr window, uint message, IntPtr wParam, string text, uint flags, uint timeout, out UIntPtr result);
 [DllImport("user32.dll", CharSet=CharSet.Unicode, EntryPoint="SendMessageTimeoutW")]
 static extern IntPtr ReadText(IntPtr window, uint message, IntPtr wParam, StringBuilder text, uint flags, uint timeout, out UIntPtr result);
 public static IntPtr[] TopWindows(int process) {
  var result = new List<IntPtr>();
  EnumWindows((window, state) => { uint owner; GetWindowThreadProcessId(window, out owner); if (owner == process) result.Add(window); return true; }, IntPtr.Zero);
  return result.ToArray();
 }
 public static IntPtr[] Children(IntPtr parent) {
  var result = new List<IntPtr>();
  EnumChildWindows(parent, (window, state) => { result.Add(window); return true; }, IntPtr.Zero);
  return result.ToArray();
 }
 public static string Class(IntPtr window) { var text = new StringBuilder(256); GetClassNameW(window, text, text.Capacity); return text.ToString(); }
 public static string Text(IntPtr window) { var text = new StringBuilder(4096); UIntPtr result; ReadText(window, 13, (IntPtr)text.Capacity, text, 2, 1000, out result); return text.ToString(); }
 public static void SetText(IntPtr window, string value) { UIntPtr result; if (SendText(window, 12, IntPtr.Zero, value, 2, 1000, out result) == IntPtr.Zero) throw new Exception("Directory input blocked while editing the path"); }
 public static void Click(IntPtr button) { if (button == IntPtr.Zero) throw new Exception("Installer button missing"); PostMessageW(button, 0xF5, IntPtr.Zero, IntPtr.Zero); }
}
"@
}
function Wait-Installer([scriptblock]$Check, [string]$Operation, [int]$TimeoutSeconds = 40) {
 $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
 do {
  $value = & $Check
  if ($value) { return $value }
  if ($installer.HasExited) { throw "Installer exited before $Operation (code $($installer.ExitCode))" }
  Start-Sleep -Milliseconds 100
 } while ([DateTime]::UtcNow -lt $deadline)
 throw "Timed out waiting for $Operation"
}
function Find-Control([IntPtr]$Parent, [string]$Class) {
 foreach ($child in [InstallerDirectoryWindows]::Children($Parent)) {
  if ([InstallerDirectoryWindows]::Class($child) -eq $Class) { return $child }
 }
 return [IntPtr]::Zero
}
function Read-Dialogs {
 @([InstallerDirectoryWindows]::TopWindows($installer.Id) | Where-Object { [InstallerDirectoryWindows]::Class($_) -eq '#32770' })
}
function Assert-NoValidationDialog {
 foreach ($dialog in (Read-Dialogs)) {
  foreach ($child in [InstallerDirectoryWindows]::Children($dialog)) {
   if ([InstallerDirectoryWindows]::Class($child) -eq 'Static' -and [InstallerDirectoryWindows]::Text($child) -match '请选择空的独立目录|无法安装到此位置|所选文件夹中已有其他文件') {
    throw 'Editing or browsing the directory opened a validation error dialog'
   }
  }
 }
}
$validPath = Join-Path $runRoot '新的安装位置\MyGateway'
$data = New-Item -ItemType Directory -Path (Join-Path $validPath 'data') -Force
$oldExe = Join-Path $validPath 'MyGateway.exe'
Copy-Item -LiteralPath "$env:SystemRoot\System32\where.exe" -Destination $oldExe
$oldHash = (Get-FileHash -LiteralPath $oldExe).Hash
$marker = Join-Path $validPath 'mygateway-go.install'
[IO.File]::WriteAllText($marker, "[Install]`r`nDirectory=$validPath`r`nRegistered=0`r`n", [Text.Encoding]::Unicode)
$sentinel = Join-Path $data.FullName 'keep.txt'
[IO.File]::WriteAllText($sentinel, 'Keep user data during a locked upgrade.')
$dataHash = (Get-FileHash -LiteralPath $sentinel).Hash
$lock = [IO.File]::Open($oldExe, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
$installer = $null
$wizard = [IntPtr]::Zero
$previousTestData = $env:MY_GATEWAY_TEST_DATA
try {
 $env:MY_GATEWAY_TEST_DATA = $data.FullName
 # /VERIFYONLY exercises the normal file copy without registering a test installation.
 $installer = Start-Process -FilePath $SetupPath -ArgumentList @('/S','/VERIFYONLY', "/D=$validPath") -WindowStyle Hidden -PassThru
 if (-not $installer.WaitForExit(180000)) { throw 'Silent Setup timed out on a locked executable' }
 if ($installer.ExitCode -eq 0 -or (Test-Path -LiteralPath (Join-Path $validPath 'LICENSE'))) { throw "Silent Setup skipped a locked executable or reported success (exit $($installer.ExitCode))" }
 if ((Get-FileHash -LiteralPath $oldExe).Hash -ne $oldHash -or (Get-FileHash -LiteralPath $sentinel).Hash -ne $dataHash) { throw 'Blocked Setup changed the executable or data' }
 $installer.Dispose()
 $installer = Start-Process -FilePath $SetupPath -ArgumentList @('/VERIFYONLY', "/D=$runRoot\MyGateway") -WindowStyle Hidden -PassThru
 $wizard = Wait-Installer { foreach ($window in (Read-Dialogs)) { if ([InstallerDirectoryWindows]::GetDlgItem($window, 1) -ne [IntPtr]::Zero) { return $window } } } 'installer wizard'
 [InstallerDirectoryWindows]::Click([InstallerDirectoryWindows]::GetDlgItem($wizard, 1))
 $null = Wait-Installer { (Find-Control $wizard 'RichEdit20W') -ne [IntPtr]::Zero } 'license page'
 [InstallerDirectoryWindows]::Click([InstallerDirectoryWindows]::GetDlgItem($wizard, 1))
 $edit = Wait-Installer { foreach ($child in [InstallerDirectoryWindows]::Children($wizard)) { $candidate = [InstallerDirectoryWindows]::GetDlgItem($child, 1019); if ($candidate -ne [IntPtr]::Zero) { return $candidate } } } 'installation directory page'
 # A nonempty parent is valid during browsing; validation belongs to Install.
 [InstallerDirectoryWindows]::SetText($edit, $runRoot)
 Assert-NoValidationDialog
 $browse = Wait-Installer { foreach ($child in [InstallerDirectoryWindows]::Children($wizard)) { $candidate = [InstallerDirectoryWindows]::GetDlgItem($child, 1001); if ($candidate -ne [IntPtr]::Zero -and [InstallerDirectoryWindows]::Class($candidate) -eq 'Button') { return $candidate } } } 'Browse button'
 [InstallerDirectoryWindows]::Click($browse)
 $folderDialog = Wait-Installer { Assert-NoValidationDialog; foreach ($window in (Read-Dialogs)) { if ((Find-Control $window 'SysTreeView32') -ne [IntPtr]::Zero) { return $window } } } 'folder chooser'
 Assert-NoValidationDialog
 [InstallerDirectoryWindows]::Click([InstallerDirectoryWindows]::GetDlgItem($folderDialog, 1))
 $null = Wait-Installer { Assert-NoValidationDialog; if ($folderDialog -notin (Read-Dialogs)) { return $true } } 'folder chooser selection'
 [InstallerDirectoryWindows]::SetText($edit, $runRoot)
 Assert-NoValidationDialog
 [InstallerDirectoryWindows]::Click([InstallerDirectoryWindows]::GetDlgItem($wizard, 1))
 $validation = Wait-Installer { foreach ($window in (Read-Dialogs)) { foreach ($child in [InstallerDirectoryWindows]::Children($window)) { if ([InstallerDirectoryWindows]::Class($child) -eq 'Static' -and [InstallerDirectoryWindows]::Text($child).Contains('所选文件夹中已有其他文件')) { return $window } } } } 'validation after Install'
 $dismiss = [InstallerDirectoryWindows]::GetDlgItem($validation, 1)
 if ($dismiss -eq [IntPtr]::Zero) { $dismiss = [InstallerDirectoryWindows]::GetDlgItem($validation, 2) }
 [InstallerDirectoryWindows]::Click($dismiss)
 $null = Wait-Installer { if ($validation -notin (Read-Dialogs)) { return $true } } 'validation dismissal'
 [InstallerDirectoryWindows]::SetText($edit, $validPath)
 Assert-NoValidationDialog
 [InstallerDirectoryWindows]::Click($browse)
 $secondFolderDialog = Wait-Installer { Assert-NoValidationDialog; foreach ($window in (Read-Dialogs)) { if ((Find-Control $window 'SysTreeView32') -ne [IntPtr]::Zero) { return $window } } } 'second Browse interaction'
 [InstallerDirectoryWindows]::Click([InstallerDirectoryWindows]::GetDlgItem($secondFolderDialog, 2))
 $null = Wait-Installer { Assert-NoValidationDialog; if ($secondFolderDialog -notin (Read-Dialogs)) { return $true } } 'folder chooser cancellation'
 if ([InstallerDirectoryWindows]::Text($edit) -ne $validPath) { throw 'Canceling Browse changed the selected install path' }
 if ((Get-Content -LiteralPath (Join-Path $runRoot 'unrelated-file.txt') -Raw) -ne 'Keep files in the selected parent directory.') { throw 'Directory selection altered existing files' }
 Write-Output 'Directory editing, Browse selection/cancel, repeated Browse and Install-only validation passed.'
 [InstallerDirectoryWindows]::Click([InstallerDirectoryWindows]::GetDlgItem($wizard, 1))
 $blocked = Wait-Installer { foreach ($window in (Read-Dialogs)) { foreach ($child in [InstallerDirectoryWindows]::Children($window)) {
  $text = [InstallerDirectoryWindows]::Text($child)
  if ($text.Contains($oldExe) -and $text -match '退出 My Gateway|Quit My Gateway') { return $window }
 } } } 'locked-file instructions'
 $retry = [InstallerDirectoryWindows]::GetDlgItem($blocked, 4)
 if ($retry -eq [IntPtr]::Zero -or [InstallerDirectoryWindows]::GetDlgItem($blocked, 2) -eq [IntPtr]::Zero -or [InstallerDirectoryWindows]::GetDlgItem($blocked, 5) -ne [IntPtr]::Zero) { throw 'Locked-file dialog must offer Retry/Cancel, never Ignore' }
 $lock.Dispose()
 [InstallerDirectoryWindows]::Click($retry)
 # The Finish page offers to run My Gateway, unchecked by default. Leave that box alone.
 $null = Wait-Installer { foreach ($child in [InstallerDirectoryWindows]::Children($wizard)) {
  if ([InstallerDirectoryWindows]::Class($child) -eq 'Button' -and [InstallerDirectoryWindows]::Text($child).Contains('My Gateway')) { return $true }
 } } 'successful installation after Retry' 180
 [InstallerDirectoryWindows]::Click([InstallerDirectoryWindows]::GetDlgItem($wizard, 1))
 if (-not $installer.WaitForExit(30000) -or $installer.ExitCode -ne 0) { throw 'Retried Setup did not finish successfully' }
 $installedVersion = (Get-Item -LiteralPath $oldExe).VersionInfo.FileVersion
 if ($installedVersion -ne (Get-Item -LiteralPath $SetupPath).VersionInfo.FileVersion -or -not (Test-Path -LiteralPath (Join-Path $validPath 'Uninstall.exe')) -or (Get-FileHash -LiteralPath $sentinel).Hash -ne $dataHash) { throw 'Retry failed to install the expected version and preserve data' }
 Write-Output 'Locked silent upgrade failed safely; interactive Retry replaced the executable and preserved data.'
} finally {
 $env:MY_GATEWAY_TEST_DATA = $previousTestData
 $lock.Dispose()
 if ($installer -and -not $installer.HasExited) {
  if ($wizard -ne [IntPtr]::Zero) { [InstallerDirectoryWindows]::PostMessageW($wizard, 0x10, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null }
  $closeDeadline = [DateTime]::UtcNow.AddSeconds(5)
  while (-not $installer.HasExited -and [DateTime]::UtcNow -lt $closeDeadline) {
   foreach ($window in (Read-Dialogs)) {
    $yes = [InstallerDirectoryWindows]::GetDlgItem($window, 6)
    if ($yes -ne [IntPtr]::Zero) { [InstallerDirectoryWindows]::Click($yes) }
   }
   Start-Sleep -Milliseconds 100
  }
  if (-not $installer.HasExited) { Stop-Process -Id $installer.Id; $installer.WaitForExit() }
 }
 if ($installer) { $installer.Dispose() }
 $ownedRoot = Get-Item -LiteralPath $runRoot -ErrorAction Stop
 if ($ownedRoot.FullName -ne (Join-Path $workingRoot $runName) -or ($ownedRoot.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Refusing to remove an unexpected verification directory' }
 Remove-Item -LiteralPath $ownedRoot.FullName -Recurse -Force
}
