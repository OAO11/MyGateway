import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import {validateModel} from '../src/core/domain.js';
import {autoCompactionHint,claudeCompactionPreviewModels} from '../src/renderer/context-compaction-view.js';
import {defaultState,makeProvider,routesFor} from '../src/core/domain.js';

import {claudeCompactionWindow,claudeUnknownContextWindow} from '../src/core/context-compaction.js';
const model=extra=>validateModel({id:'custom',contextWindow:272000,maxOutput:8192,...extra});
test('visible compaction targets follow the window without making 1M an enable switch',()=>{
 const m=model({});let hint=autoCompactionHint(m,'codex');assert.equal(hint.targetTokens,244800);assert.equal(hint.budgetTokens,244800);assert.ok(hint.label.includes('90%'));assert.ok(hint.detail.includes('244,800'));
 m.context1m=true;hint=autoCompactionHint(m,'opencode');assert.equal(hint.targetTokens,900000);assert.ok(hint.detail.includes('900,000'));assert.ok(hint.title.includes('与 1M 开关无关'));
 m.context1m=false;assert.equal(autoCompactionHint(m,'claude').targetTokens,244800);
});
test('a smaller input cap is explained as earlier compaction, not relabeled as a 90 percent model capacity',()=>{
 const m=model({maxInput:100000,limitSources:{maxInput:'manual'}}),hint=autoCompactionHint(m,'opencode');assert.equal(hint.targetTokens,244800);assert.equal(hint.budgetTokens,100000);assert.ok(hint.title.includes('100,000'));assert.ok(hint.title.includes('提前'));
});
test('Claude minimum/native window limitations are visible, not silently advertised as exact 90 percent support',()=>{
 const hint=autoCompactionHint(model({contextWindow:64000}),'claude');assert.equal(hint.budgetTokens,100000);assert.ok(hint.label.includes('CLI'));assert.ok(hint.title.includes('100K'));
});
test('incomplete numeric edits show a validation hint instead of a negative/NaN compaction threshold',()=>{
 for(const value of [0,NaN,-1]){const hint=autoCompactionHint({...model({}),contextWindow:value,limitSources:{contextWindow:'manual'}},'codex');assert.equal(hint.targetTokens,null);assert.ok(!hint.detail.includes('NaN'));}
});
test('model editor renders an always-on hint and refreshes it after a numeric edit',()=>{
 const source=fs.readFileSync('src/renderer/model-editor.js','utf8');assert.ok(source.includes('autoCompactionHint'));assert.ok(source.includes('data-auto-compaction'));assert.ok(source.includes('hint.outerHTML=compactionInfo(m,i)'));
 const html=fs.readFileSync('src/renderer/index.html','utf8');assert.ok(html.includes('默认自动压缩'));assert.ok(html.includes('90%'));
});

test('Claude mixed-window hints match the actual native configuration and update when a peer changes',()=>{
 const large=model({clients:['claude']}),small=model({id:'small-custom',contextWindow:128000,clients:['claude']});
 let hint=autoCompactionHint(large,'claude',[large,small]);
 assert.equal(hint.targetTokens,244800);assert.equal(hint.budgetTokens,115200);assert.ok(hint.title.includes('115,200'));assert.ok(hint.title.includes('混合'));
 small.contextWindow=200000;hint=autoCompactionHint(large,'claude',[large,small]);assert.equal(hint.budgetTokens,180000);
 assert.equal(autoCompactionHint(large,'codex',[large,small]).budgetTokens,244800);
 large.context1m=true;assert.equal(autoCompactionHint(large,'claude',[large,small]).budgetTokens,900000);
});
test('Claude hint peers keep client selections when saving provider inventory',()=>{
 const state=defaultState(),a=makeProvider({name:'A',baseUrl:'http://localhost:1',protocols:['messages'],models:[{id:'custom-a',contextWindow:128000,maxOutput:8192,clients:['claude']}]}),b=makeProvider({name:'B',baseUrl:'http://localhost:2',protocols:['messages'],models:[{id:'custom-b',contextWindow:272000,maxOutput:8192,clients:['claude']}]});
 state.providers=[a,b];state.clients.claude.activeProviderId=a.id;
 for(const initial of ['direct','aggregate'])for(const next of ['direct','aggregate'])for(const enabled of [true,false]){
  const current=structuredClone(state);current.clients.claude.mode=initial;current.clients.claude.providerIds=initial==='aggregate'?[a.id]:[];
  const draft={...structuredClone(b),enabled,clientModes:{claude:next}},peers=claudeCompactionPreviewModels(draft,current),saved=structuredClone(current);saved.providers[1]=draft;
  const rows=routesFor(saved,'claude');assert.deepEqual(peers.map(m=>m.id).sort(),rows.map(r=>r.model.id).sort());
  assert.equal(autoCompactionHint(draft.models[0],'claude',peers).budgetTokens,claudeCompactionWindow(draft.models[0],claudeUnknownContextWindow(rows)));
 }
});
