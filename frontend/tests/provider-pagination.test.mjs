import assert from 'node:assert/strict';
import test from 'node:test';
import {createProvidersView} from '../src/renderer/providers-view.ts';

function fixture(count=19){
 const state={providers:Array.from({length:count},(_,i)=>({id:'p'+(i+1),name:'Provider '+(i+1),baseUrl:'https://example.test',enabled:true,protocols:['responses'],models:[]}))};
 const view=createProvidersView({getState:()=>state,esc:String,icon:()=>'',heading:()=>'',empty:()=>'<p>Empty</p>'});
 const rows=()=>[...view.render().matchAll(/data-provider-row="([^"]+)"/g)].map(match=>match[1]);
 const change=(id,value,checked=false)=>view.change({id,value,checked,dataset:{}});
 return {state,view,rows,change};
}
test('provider list defaults to eight rows and offers all requested page sizes',()=>{
 const {view,rows}=fixture();assert.equal(rows().length,8);
 for(const size of [4,8,16,32,64])assert.match(view.render(),new RegExp('<option value="'+size+'"'));
});
test('page sizes and navigation bound the displayed rows',()=>{
 const {view,rows,change}=fixture(70);
 for(const size of [4,8,16,32,64]){change('provider-page-size',String(size));assert.equal(rows().length,size);view.movePage(1);assert.equal(rows()[0],'p'+(size+1));}
 change('provider-page-number','999');assert.equal(rows().at(-1),'p70');view.movePage(1);assert.equal(rows().at(-1),'p70');
 change('provider-page-number','-3');assert.equal(rows()[0],'p1');view.movePage(-1);assert.equal(rows()[0],'p1');
 change('provider-page-size','NaN');change('provider-page-number','NaN');assert.equal(rows().length,64);
});
test('search and page size changes reset the page; deleting the final page clamps it',()=>{
 const {state,view,rows,change}=fixture();change('provider-page-size','4');change('provider-page-number','5');assert.deepEqual(rows(),['p17','p18','p19']);
 state.providers=state.providers.slice(0,16);assert.deepEqual(rows(),['p13','p14','p15','p16']);
 view.search('Provider 1');assert.deepEqual(rows(),['p1','p10','p11','p12']);
 view.movePage(1);change('provider-page-size','8');assert.equal(rows()[0],'p1');
 view.search('missing');assert.deepEqual(rows(),[]);assert.match(view.render(),/0 \/ 0/);
});
test('select all is restricted to the current page and preserves other pages selections',()=>{
 const {state,view,change}=fixture();change('provider-page-size','4');change('provider-select-all','',true);assert.deepEqual(view.selection(),['p1','p2','p3','p4']);
 view.movePage(1);change('provider-select-all','',true);assert.equal(view.selection().length,8);
 change('provider-select-all','',false);assert.deepEqual(view.selection(),['p1','p2','p3','p4']);
 state.providers=state.providers.filter(p=>p.id!=='p1');assert.deepEqual(view.selection(),['p2','p3','p4']);
});
test('refresh retains scroll but switching provider pages resets the list scroll',()=>{
 const {view}=fixture();const records={dataset:{providerSearch:'',providerPage:'1',providerPageSize:'8'},scrollTop:240,scrollLeft:5};
 const root={querySelector:selector=>selector==='.provider-records'?records:null};
 view.captureViewport(root);records.scrollTop=0;view.restoreViewport(root);assert.equal(records.scrollTop,240);
 view.movePage(1);view.captureViewport(root);view.render();records.dataset.providerPage='2';view.restoreViewport(root);assert.equal(records.scrollTop,0);
});
