import {PROXY_SCRIPT_TEMPLATE} from './scripts-view.js';
const escapeHtml = value => value.replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
// This is display-only tokenization. Source is never interpreted by the renderer.
export function highlightJavaScript(source) {
  const tokens = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\b(const|let|var|return|if|else|throw|new|async|await|function|class|try|catch|finally|true|false|null|undefined|require|import|export|from)\b|\b(\d+(?:\.\d+)?)\b/g;
  let html='',offset=0;
  for (const match of source.matchAll(tokens)) {
    html+=escapeHtml(source.slice(offset,match.index));
    const kind=match[1]?'comment':match[2]?'string':match[3]?'keyword':'number';
    html+='<span class="code-'+kind+'">'+escapeHtml(match[0])+'</span>';
    offset=match.index+match[0].length;
  }
  return html+escapeHtml(source.slice(offset))+'\n';
}
export function mountCodeEditor({confirmAction,toast}) {
  const code=document.querySelector('#script-code');
  const highlight=document.querySelector('#script-highlight');
  const lines=document.querySelector('#script-line-numbers');
  const dialog=document.querySelector('#script-editor');
  const expand=document.querySelector('#script-expand-code');
  function scroll(){highlight.style.transform=`translate(${-code.scrollLeft}px,${-code.scrollTop}px)`;lines.style.transform=`translateY(${-code.scrollTop}px)`;}
  function render(){highlight.innerHTML=highlightJavaScript(code.value);lines.textContent=Array.from({length:code.value.split('\n').length},(_,i)=>i+1).join('\n');scroll();}
  code.addEventListener('input',render);code.addEventListener('scroll',scroll);
  code.addEventListener('keydown',event=>{if(event.key!=='Tab')return;event.preventDefault();code.setRangeText('  ',code.selectionStart,code.selectionEnd,'end');code.dispatchEvent(new Event('input',{bubbles:true}));});
  document.querySelector('#script-copy-code').onclick=async()=>{try{await navigator.clipboard.writeText(code.value);toast('代码已复制');}catch{toast('复制失败，请选择代码后按 Ctrl+C',true);}};
  expand.onclick=()=>{const expanded=dialog.classList.toggle('code-expanded');expand.setAttribute('aria-pressed',String(expanded));expand.setAttribute('aria-label',expanded?'还原代码编辑器':'展开代码编辑器');expand.title=expanded?'还原代码编辑器':'展开代码编辑器';};
  dialog.addEventListener('close',()=>{dialog.classList.remove('code-expanded');expand.setAttribute('aria-pressed','false');expand.setAttribute('aria-label','展开代码编辑器');expand.title='展开代码编辑器';});
  document.querySelector('#script-example').onclick=async()=>{try{if(code.value.trim()&&code.value!==PROXY_SCRIPT_TEMPLATE&&!await confirmAction('载入代码示例？','这会替换编辑器中尚未保存的代码。'))return;code.value=PROXY_SCRIPT_TEMPLATE;code.dispatchEvent(new Event('input',{bubbles:true}));code.scrollTop=0;code.scrollLeft=0;code.focus();}catch(error){toast(error.message,true);}};
  render();
}
