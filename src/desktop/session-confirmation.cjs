const {getConfirmation}=require('./confirmation.cjs');
// Main still owns planning, target tokens and execution; the prompt stays in the main window.
function confirmSessionDeletion(parent,initial,options={}){
 return getConfirmation(parent).request({...initial,title:`删除 ${initial.count} 个会话？`,text:'会从本地永久删除，不经过回收站，无法撤销。',warning:'无需退出 CLI。若所选会话仍在对话，客户端可能再次保存新记录。',kind:'delete',confirmLabel:'永久删除'},options);
}
module.exports={confirmSessionDeletion};
