import assert from 'node:assert/strict';
import test from 'node:test';
import {createProvidersView} from '../src/features/providers/providers-view.ts';

function fixture(count=19){
 const state={providers:Array.from({length:count},(_,i)=>({id:'p'+(i+1),name:'Provider '+(i+1),baseUrl:'https://example.test',enabled:true,protocols:['responses'],models:[]}))};
 const view=createProvidersView({getState:()=>state,esc:String,icon:()=>'',heading:()=>'',empty:()=>'<p>Empty</p>'});
 const rows=()=>[...view.render().matchAll(/data-provider-row="([^"]+)"/g)].map(match=>match[1]);
 const change=(id,value,checked=false)=>view.change({id,value,checked,dataset:{}});
 return {state,view,rows,change};
}
test('provider list defaults to twenty rows and offers the shared page sizes',()=>{
 const {view,rows}=fixture(25);assert.equal(rows().length,20);
 for(const size of [10,20,50,100,200])assert.match(view.render(),new RegExp('<option value="'+size+'"'));
});
test('page sizes and navigation bound the displayed rows',()=>{
 const {view,rows,change}=fixture(250);
 for(const size of [10,20,50,100,200]){change('provider-page-size',String(size));assert.equal(rows().length,size);view.movePage(1);assert.equal(rows()[0],'p'+(size+1));}
 view.goToPage(999);assert.equal(rows().at(-1),'p250');view.movePage(1);assert.equal(rows().at(-1),'p250');
 view.goToPage(-3);assert.equal(rows()[0],'p1');view.movePage(-1);assert.equal(rows()[0],'p1');
 change('provider-page-size','NaN');view.goToPage(Number.NaN);assert.equal(rows().length,200);
});
test('search and page size changes reset the page; deleting the final page clamps it',()=>{
 const {state,view,rows,change}=fixture(29);change('provider-page-size','10');view.goToPage(3);assert.deepEqual(rows(),['p21','p22','p23','p24','p25','p26','p27','p28','p29']);
 state.providers=state.providers.slice(0,20);assert.deepEqual(rows(),['p11','p12','p13','p14','p15','p16','p17','p18','p19','p20']);
 view.search('Provider 1');assert.deepEqual(rows(),['p1','p10','p11','p12','p13','p14','p15','p16','p17','p18']);
 view.movePage(1);change('provider-page-size','20');assert.equal(rows()[0],'p1');
 view.search('missing');assert.deepEqual(rows(),[]);assert.match(view.render(),/0 \/ 0/);
});
test('select all is restricted to the current page and preserves other pages selections',()=>{
 const {state,view,change}=fixture();change('provider-page-size','10');change('provider-select-all','',true);assert.deepEqual(view.selection(),['p1','p2','p3','p4','p5','p6','p7','p8','p9','p10']);
 view.movePage(1);change('provider-select-all','',true);assert.equal(view.selection().length,19);
 change('provider-select-all','',false);assert.deepEqual(view.selection(),['p1','p2','p3','p4','p5','p6','p7','p8','p9','p10']);
 state.providers=state.providers.filter(p=>p.id!=='p1');assert.deepEqual(view.selection(),['p2','p3','p4','p5','p6','p7','p8','p9','p10']);
});
test('refresh retains scroll but switching provider pages resets the list scroll',()=>{
 const {view}=fixture(45);const records={dataset:{providerSearch:'',providerPage:'1',providerPageSize:'20'},scrollTop:240,scrollLeft:5};
 const root={querySelector:selector=>selector==='.provider-records'?records:null};
 view.captureViewport(root);records.scrollTop=0;view.restoreViewport(root);assert.equal(records.scrollTop,240);
 view.movePage(1);view.captureViewport(root);view.render();records.dataset.providerPage='2';view.restoreViewport(root);assert.equal(records.scrollTop,0);
});
