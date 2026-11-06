// Version information never blocks saving or syncing an installed client's configuration.
export function clientVersionProblem(_client,info){
 if(!info?.installed)return '未检测到客户端，请先安装客户端，再点击重新检测';
 return null;
}
