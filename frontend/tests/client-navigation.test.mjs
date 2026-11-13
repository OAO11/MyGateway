import assert from 'node:assert/strict';
import test from 'node:test';
import {createClientApplicationsView} from '../src/features/clients/client-applications-view.ts';

function fixture(){
 const elements=['codex','claude'].map(client=>({dataset:{clientConfig:client},open:true}));
 const buttons=elements.map(element=>({client:element.dataset.clientConfig,expanded:'true',setAttribute(name,value){if(name==='aria-expanded')this.expanded=value;}}));
 globalThis.document={querySelector:selector=>elements.find(el=>selector.includes('"'+el.dataset.clientConfig+'"')),querySelectorAll:selector=>selector==='[data-client-config]'?elements:buttons.filter(button=>selector.includes('"'+button.client+'"'))};
 const state={clientsDetected:Object.fromEntries(elements.map(el=>[el.dataset.clientConfig,{installed:true,version:'1.0',path:'fixture'}])),paths:{},syncStatus:{}};
 const view=createClientApplicationsView({getState:()=>state,esc:String,icon:()=>'',routing:{render:()=>'<p>Unsaved draft</p>'},syncBadge:()=>''});
 const details=()=>[...view.render().matchAll(/<details[^>]*>/g)].map(match=>match[0]);
 return {view,elements,buttons,details};
}
test('refresh on the clients page preserves expanded configuration',()=>{
 const {view,details}=fixture();view.capture();assert.ok(details().every(tag=>/ open>/.test(tag)));view.capture();assert.ok(details().every(tag=>/ open>/.test(tag)));
});
test('leaving clients clears expanded state without visibly closing panels before navigation',()=>{
 const {view,elements,buttons,details}=fixture();view.capture();view.leave();
 assert.ok(elements.every(el=>el.open));assert.ok(buttons.every(button=>button.expanded==='true'));assert.ok(details().every(tag=>!(/ open>/.test(tag))));
 assert.match(view.render(),/Unsaved draft/);
});
test('clients can be expanded again after returning and will collapse on the next departure',()=>{
 const {view,elements,details}=fixture();view.leave();elements.forEach(element=>{element.open=false;});view.toggle('codex');view.capture();assert.match(details().find(tag=>tag.includes('id="client-config-codex"')),/ open>/);view.leave();assert.ok(details().every(tag=>!(/ open>/.test(tag))));
});
