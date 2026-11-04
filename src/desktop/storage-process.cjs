// Enumerates application processes only. Never stops a process and never inspects CLI session content.
const {execFileSync}=require('node:child_process');
function guardLegacyProcess(){
 if(process.platform!=='win32')return;
 const script=`$ErrorActionPreference='Stop'; $p=@(Get-CimInstance Win32_Process -Filter "Name='My Gateway.exe'" | Where-Object { $_.ProcessId -ne ${process.pid} -and $_.CommandLine -notmatch '(?i)--type=' }); if($p.Count -gt 0){[Console]::Write('busy')}`;
 let output;try{output=execFileSync('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,encoding:'utf8',timeout:15000,maxBuffer:4096});}
 catch{throw new Error('无法确认旧版 My Gateway 是否仍在写入数据，迁移已停止，旧数据未清理。请稍后重试。');}
 if(output.trim())throw new Error('请先退出另一个 My Gateway（含托盘中的旧版）再迁移数据；无需退出 Codex、Claude 或 OpenCode。');
}
module.exports={guardLegacyProcess};
