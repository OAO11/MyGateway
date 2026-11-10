import assert from 'node:assert/strict';
import test from 'node:test';
import {mountFilePicker} from '../src/renderer/file-picker.ts';

// Small DOM fixture for the picker: use its real event handlers and asynchronous
// bridge calls, including stale responses and native-dialog cancellation.
class Element {
 constructor(){this.value='';this.textContent='';this.disabled=false;this.hidden=false;this.checked=false;this.children=[];this.dataset={};this.attributes={};this.firstChild={textContent:''};this.classes=new Set();this.classList={add:c=>this.classes.add(c),remove:c=>this.classes.delete(c),contains:c=>this.classes.has(c)};}
 setAttribute(name,value){this.attributes[name]=value;}
 getAttribute(name){return this.attributes[name];}
 append(...children){this.children.push(...children);}
 replaceChildren(...children){this.children=children;}
 querySelectorAll(selector){return selector==='.selected'?this.children.filter(c=>c.classes.has('selected')):this.children;}
}
const flush=()=>new Promise(resolve=>setImmediate(resolve));
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
function fixture(t,mode='open'){
 const elements=new Map();
 const get=id=>{if(!elements.has(id))elements.set(id,new Element());return elements.get(id);};
 let current={id:'prompt-1',kind:'file',phase:'ready',file:{mode,extensions:mode==='open'?['js','cjs']:['json'],directory:'D:\\Desktop',defaultName:'providers.json'}};
 const calls=[],native=deferred();
 let listingHandler=async payload=>({directory:payload.directory,parent:'D:\\Desktop',entries:[{name:'strip-proxy.js',directory:false}],offset:0,total:1});
 const oldWindow=globalThis.window,oldDocument=globalThis.document;
 globalThis.document={createElement:()=>new Element()};
 globalThis.window={gateway:{invoke:async(method,payload)=>{calls.push({method,payload});return method==='browseFiles'?listingHandler(payload):native.promise;}}};
 t.after(()=>{globalThis.window=oldWindow;globalThis.document=oldDocument;});
 const picker=mountFilePicker({querySelector:get},{getCurrent:()=>current});
 picker.show(current,true);
 return {get,calls,native,picker,state:()=>current,setState:value=>{current=value;},setListing:handler=>{listingHandler=handler;}};
}

test('script import opens the native file chooser and selects the returned JavaScript file',async t=>{
 const f=fixture(t);await flush();
 const button=f.get('#file-choose-directory');
 assert.equal(button.textContent,'选择文件…');
 f.get('#file-directory').value='D:\\Desktop\\grok\\2';
 f.get('#file-search').value='previous search';
 const pending=button.onclick();
 assert.equal(button.disabled,true);
 assert.deepEqual(f.calls.at(-1),{method:'chooseFile',payload:{id:'prompt-1',directory:'D:\\Desktop\\grok\\2'}});
 const path='D:\\Desktop\\grok\\2\\strip-proxy.js';
 f.native.resolve({cancelled:false,directory:'D:\\Desktop\\grok\\2',path});await pending;
 assert.equal(f.picker.value().path,path);
 assert.equal(f.get('#file-search').value,'');
 const selected=f.get('#file-list').children.find(item=>item.dataset.name==='strip-proxy.js');
 assert.equal(selected.getAttribute('aria-pressed'),'true');
 assert.equal(selected.classList.contains('selected'),true);
 assert.equal(button.disabled,false);
});

test('save mode keeps the directory chooser and existing filename',async t=>{
 const f=fixture(t,'save');await flush();
 assert.equal(f.get('#file-choose-directory').textContent,'选择文件夹…');
 const before=f.picker.value().path;
 const pending=f.get('#file-choose-directory').onclick();
 assert.equal(f.calls.at(-1).method,'chooseFileDirectory');
 f.native.resolve({cancelled:false,directory:'D:\\Exports'});await pending;
 assert.equal(f.get('#file-directory').value,'D:\\Exports');
 assert.equal(f.picker.value().path,before);
});

test('cancelling the native dialog preserves the current selection',async t=>{
 const f=fixture(t);await flush();
 f.get('#file-path').value='D:\\Desktop\\existing.js';
 const pending=f.get('#file-choose-directory').onclick();
 f.native.resolve({cancelled:true});await pending;
 assert.equal(f.picker.value().path,'D:\\Desktop\\existing.js');
 assert.equal(f.calls.filter(c=>c.method==='browseFiles').length,1);
 assert.equal(f.get('#file-choose-directory').disabled,false);
});

test('native chooser errors restore the button and allow another attempt',async t=>{
 const f=fixture(t);await flush();
 const pending=f.get('#file-choose-directory').onclick();
 f.native.reject(new Error('dialog unavailable'));await pending;
 assert.equal(f.get('#file-error').textContent,'dialog unavailable');
 assert.equal(f.get('#file-choose-directory').disabled,false);
});

test('duplicate clicks and prompt refreshes do not open another native dialog',async t=>{
 const f=fixture(t);await flush();
 const button=f.get('#file-choose-directory'),pending=button.onclick();
 f.picker.show(f.state(),false);
 assert.equal(button.disabled,true);
 await button.onclick();
 assert.equal(f.calls.filter(c=>c.method==='chooseFile').length,1);
 f.native.resolve({cancelled:true});await pending;
 assert.equal(button.disabled,false);
});

test('native results from a dismissed prompt do not overwrite another prompt',async t=>{
 const f=fixture(t);await flush();
 const pending=f.get('#file-choose-directory').onclick();
 f.setState({...f.state(),id:'prompt-2'});f.picker.show(f.state(),true);await flush();
 f.get('#file-path').value='D:\\Desktop\\new.js';
 f.native.resolve({cancelled:false,path:'D:\\Desktop\\old.js',directory:'D:\\Desktop'});await pending;
 assert.equal(f.picker.value().path,'D:\\Desktop\\new.js');
});

test('late directory listings cannot replace the selected file directory',async t=>{
 const f=fixture(t);await flush();
 const old=deferred();f.setListing(()=>old.promise);
 f.get('#file-directory').value='D:\\Old';
 const browsing=f.get('#file-go').onclick();
 const choosing=f.get('#file-choose-directory').onclick();
 f.setListing(async p=>({directory:p.directory,parent:'D:\\',entries:[{name:'strip-proxy.js',directory:false}],offset:0,total:1}));
 f.native.resolve({cancelled:false,path:'D:\\New\\strip-proxy.js',directory:'D:\\New'});await choosing;
 old.resolve({directory:'D:\\Old',parent:'D:\\',entries:[],offset:0,total:0});await browsing;
 assert.equal(f.get('#file-directory').value,'D:\\New');
 assert.equal(f.picker.value().path,'D:\\New\\strip-proxy.js');
 assert.equal(f.get('#file-list').children[0].dataset.name,'strip-proxy.js');
});


test('choosing a file row replaces the previous selection and preserves it after refreshing the list',async t=>{
 const f=fixture(t);await flush();
 f.setListing(async p=>({directory:p.directory,parent:'D:\\',entries:[{name:'strip-proxy.js',directory:false},{name:'strip-proxy.test.js',directory:false},{name:'scripts',directory:true}],offset:0,total:3}));
 await f.get('#file-go').onclick();
 const [first,second,folder]=f.get('#file-list').children;
 first.onclick();assert.equal(first.getAttribute('aria-pressed'),'true');assert.equal(second.getAttribute('aria-pressed'),'false');
 second.onclick();assert.equal(first.getAttribute('aria-pressed'),'false');assert.equal(second.getAttribute('aria-pressed'),'true');
 assert.equal(f.picker.value().path,'D:\\Desktop\\strip-proxy.test.js');
 await f.get('#file-go').onclick();assert.equal(f.get('#file-list').children.filter(row=>row.getAttribute('aria-pressed')==='true').length,1);
 assert.equal(f.get('#file-list').children[1].getAttribute('aria-pressed'),'true');
 folder.onclick();await flush();assert.equal(f.calls.at(-1).payload.directory,'D:\\Desktop\\scripts');
 assert.equal(f.picker.value().path,'D:\\Desktop\\strip-proxy.test.js');
});
