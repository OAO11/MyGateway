param(
 [Parameter(Mandatory=$true)][string]$SetupPath,
 [string]$WorkingDirectory = $env:RUNNER_TEMP
)
$ErrorActionPreference = 'Stop'
$SetupPath = (Resolve-Path -LiteralPath $SetupPath).Path
if (-not $WorkingDirectory) { $WorkingDirectory = [IO.Path]::GetTempPath() }
$runRoot = Join-Path $WorkingDirectory ('MyGateway-directory-check-' + [guid]::NewGuid().ToString('N'))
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
function Wait-Installer([scriptblock]$Check, [string]$Operation) {
 $deadline = [DateTime]::UtcNow.AddSeconds(40)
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
$installer = Start-Process -FilePath $SetupPath -ArgumentList @('/VERIFYONLY', "/D=$runRoot\MyGateway") -WindowStyle Hidden -PassThru
try {
 $wizard = Wait-Installer { foreach ($window in (Read-Dialogs)) { if ([InstallerDirectoryWindows]::GetDlgItem($window, 1) -ne [IntPtr]::Zero) { return $window } } } 'installer wizard'
 [InstallerDirectoryWindows]::Click([InstallerDirectoryWindows]::GetDlgItem($wizard, 1))
 $license = Wait-Installer { Find-Control $wizard 'RichEdit20W' } 'license page'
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
 $validPath = Join-Path $runRoot '新的安装位置\MyGateway'
 [InstallerDirectoryWindows]::SetText($edit, $validPath)
 Assert-NoValidationDialog
 [InstallerDirectoryWindows]::Click($browse)
 $secondFolderDialog = Wait-Installer { Assert-NoValidationDialog; foreach ($window in (Read-Dialogs)) { if ((Find-Control $window 'SysTreeView32') -ne [IntPtr]::Zero) { return $window } } } 'second Browse interaction'
 [InstallerDirectoryWindows]::Click([InstallerDirectoryWindows]::GetDlgItem($secondFolderDialog, 2))
 $null = Wait-Installer { Assert-NoValidationDialog; if ($secondFolderDialog -notin (Read-Dialogs)) { return $true } } 'folder chooser cancellation'
 if ([InstallerDirectoryWindows]::Text($edit) -ne $validPath) { throw 'Canceling Browse changed the selected install path' }
 if ((Get-Content -LiteralPath (Join-Path $runRoot 'unrelated-file.txt') -Raw) -ne 'Keep files in the selected parent directory.') { throw 'Directory selection altered existing files' }
 Write-Output 'Directory editing, Browse selection/cancel, repeated Browse and Install-only validation passed.'
} finally {
 if (-not $installer.HasExited) {
  [InstallerDirectoryWindows]::PostMessageW($wizard, 0x10, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null
  $closeDeadline = [DateTime]::UtcNow.AddSeconds(5)
  while (-not $installer.HasExited -and [DateTime]::UtcNow -lt $closeDeadline) {
   foreach ($window in (Read-Dialogs)) {
    $yes = [InstallerDirectoryWindows]::GetDlgItem($window, 6)
    if ($yes -ne [IntPtr]::Zero) { [InstallerDirectoryWindows]::Click($yes) }
   }
   Start-Sleep -Milliseconds 100
  }
  if (-not $installer.HasExited) { Stop-Process -Id $installer.Id }
 }
}