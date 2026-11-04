# Test-only: inspect the actual Setup directory page; never press Install.
$ErrorActionPreference='Stop'
Add-Type @'
using System;using System.Text;using System.Collections.Generic;using System.Runtime.InteropServices;
public static class SetupProbe {
 public delegate bool E(IntPtr h,IntPtr p);
 [DllImport("user32.dll")]static extern bool EnumWindows(E f,IntPtr p);
 [DllImport("user32.dll")]static extern bool EnumChildWindows(IntPtr h,E f,IntPtr p);
 [DllImport("user32.dll")]static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern int GetWindowText(IntPtr h,StringBuilder b,int n);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern int GetClassName(IntPtr h,StringBuilder b,int n);
 [DllImport("user32.dll")]static extern int GetDlgCtrlID(IntPtr h);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern IntPtr SendMessage(IntPtr h,uint m,IntPtr w,string l);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern IntPtr SendMessageTimeout(IntPtr h,uint m,IntPtr w,StringBuilder b,uint flags,uint ms,out IntPtr result);
 [DllImport("user32.dll")]static extern bool PostMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
 public class Item{public long Handle;public int Id;public string Class,Text;}
 static Item I(IntPtr h){var t=new StringBuilder(4096);var c=new StringBuilder(200);IntPtr result;SendMessageTimeout(h,13,(IntPtr)4096,t,2,1000,out result);GetClassName(h,c,200);return new Item{Handle=h.ToInt64(),Id=GetDlgCtrlID(h),Class=c.ToString(),Text=t.ToString()};}
 public static Item[] Read(uint pid){var items=new List<Item>();EnumWindows((h,p)=>{uint id;GetWindowThreadProcessId(h,out id);if(id==pid){items.Add(I(h));EnumChildWindows(h,(c,z)=>{items.Add(I(c));return true;},IntPtr.Zero);}return true;},IntPtr.Zero);return items.ToArray();}
 public static void Click(long h){PostMessage((IntPtr)h,0xF5,IntPtr.Zero,IntPtr.Zero);}
 public static void SetText(long h,string v){SendMessage((IntPtr)h,12,IntPtr.Zero,v);}
}
'@
$project=(Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$version=(Get-Content -LiteralPath (Join-Path $project 'package.json') -Raw -Encoding UTF8|ConvertFrom-Json).version
$setup=Join-Path $project "release\My-Gateway-Setup-$version-win-x64.exe"
$p=Start-Process -FilePath $setup -ArgumentList '/currentuser' -WindowStyle Hidden -PassThru
try {
 $items=@(); for($i=0;$i -lt 80;$i++){Start-Sleep -Milliseconds 150;$items=@([SetupProbe]::Read($p.Id));if(@($items|Where-Object {$_.Id -eq 1 -and $_.Class -eq 'Button'}).Count){break}}
 $next=$items|Where-Object {$_.Id -eq 1 -and $_.Class -eq 'Button'}|Select-Object -First 1
 if(-not $next){throw 'Setup welcome page not found'}
 [SetupProbe]::Click($next.Handle)
 $edit=$null;for($i=0;$i -lt 60;$i++){Start-Sleep -Milliseconds 150;$items=@([SetupProbe]::Read($p.Id));$edit=$items|Where-Object {$_.Class -eq 'Edit' -and $_.Text -match '\\My Gateway$'}|Select-Object -First 1;if($edit){break}}
 if(-not $edit){$items|ConvertTo-Json|Write-Output;throw 'Editable install directory page not found'}
 $target=Join-Path $project '.test-artifacts\installer-ui-selected\My Gateway';[SetupProbe]::SetText($edit.Handle,$target)
 $items=@([SetupProbe]::Read($p.Id));$selected=$items|Where-Object {$_.Handle -eq $edit.Handle}|Select-Object -First 1
 if($selected.Text -ne $target){throw 'Setup directory could not be changed'}
 @{passed=$true;directoryEditable=$true;selectedPath=$target;installed=$false}|ConvertTo-Json|Set-Content -LiteralPath (Join-Path $project '.test-artifacts\installer-directory-ui.json') -Encoding utf8
 Write-Output 'SETUP EDITABLE DIRECTORY PAGE PASS'
} finally {if(-not $p.HasExited){Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue}}

