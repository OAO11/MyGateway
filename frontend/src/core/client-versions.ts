// Pure version policy shared by desktop operations and the renderer's readiness hints.
export function clientVersionProblem(client,info){
 if(!info?.installed)return '未检测到客户端，请先安装客户端，再点击重新检测';
 if(info.error)return info.error;
 const parts=(info.version||'').split('.').map(Number);
 if(parts.some(Number.isNaN)||parts.length!==3)return '无法确认客户端版本，初版拒绝自动写入未经确认的配置';
 if(client==='codex'&&(parts[0]!==0||![164,166].includes(parts[1])))return 'Codex 目录目前已验证 0.164.x 和 0.166.x；其他版本请等待适配';
 if(client==='claude'&&(parts[0]<2||(parts[0]===2&&parts[1]===0)||(parts[0]===2&&parts[1]===1&&parts[2]<288)))return '自动压缩的逐模型配置需要 Claude Code 2.1.288 或以上版本';
 if(client==='opencode'&&(parts[0]<1||(parts[0]===1&&(parts[1]<19||(parts[1]===19&&parts[2]<4)))))return '自动压缩目前需要已验证的 OpenCode 1.19.4 或以上版本';
 if(client==='pi'&&(parts[0]<1||(parts[0]===1&&parts[1]<4)))return 'Pi 自动压缩的逐模型配置已验证 1.4.0 或以上版本；旧包请通过 npm 升级后重新检测';
 return null;
}
