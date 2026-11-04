import assert from 'node:assert/strict';import {test}from'node:test';
import {clientReadiness,providerClientStatus}from'../src/core/client-readiness.js';
import {defaultState,makeProvider}from'../src/core/domain.js';
function fixture(){const s=defaultState();s.providers=[makeProvider({name:'A',baseUrl:'https://example.invalid',protocols:['responses','messages','chat'],models:[{id:'gpt-6-astra',clients:['codex']},{id:'claude-fable-5',clients:[]},{id:'claude-sonnet-5',clients:[]},{id:'claude-sonnet-5.5',clients:[]}]})];s.clients.codex.activeProviderId=s.providers[0].id;s.clients.claude.mode='aggregate';s.runtime={running:true};s.clientsDetected={codex:{installed:true,version:'0.164.0'},claude:{installed:true,version:'2.1.309'},opencode:{installed:true,version:'1.19.4'}};return s;}

test('reproduces Codex ready, Claude candidates not selected then supplier not activated',()=>{
 const s=fixture();assert.equal(clientReadiness(s,'codex').canSync,true);
 const p=providerClientStatus(s.providers[0],'claude');assert.equal(p.selectedCount,0);assert.equal(p.candidateCount,4);assert.equal(p.reason,'models_unselected');
 let r=clientReadiness(s,'claude');assert.equal(r.canSync,false);assert.equal(r.reason,'models_unselected');assert.ok(r.message.includes('Claude Code'));assert.ok(r.message.includes('4'));assert.equal(r.action,'select-models');
 s.providers[0].models[1].clients=['claude'];r=clientReadiness(s,'claude');assert.equal(r.reason,'provider_unselected');assert.ok(r.message.includes('聚合'));assert.equal(r.canSync,false);
 s.clients.claude.providerIds=[s.providers[0].id];r=clientReadiness(s,'claude');assert.equal(r.canSync,true);assert.equal(r.routeCount,1);
});
test('Messages protocol remains required while model names do not restrict discovery',()=>{
 const s=fixture(),p=s.providers[0];p.protocols=['responses'];assert.equal(providerClientStatus(p,'claude').reason,'protocol_missing');assert.equal(clientReadiness(s,'claude').reason,'protocol_missing');
 p.protocols=['responses','messages'];p.models=[p.models[0]];assert.equal(providerClientStatus(p,'claude').reason,'models_unselected');assert.equal(providerClientStatus(p,'claude').candidateCount,1);p.models=[];assert.equal(clientReadiness(s,'claude').reason,'no_compatible_models');
});
test('no providers and disabled providers get actionable explanations',()=>{
 const s=fixture();s.providers=[];assert.equal(clientReadiness(s,'claude').reason,'no_providers');assert.equal(clientReadiness(s,'claude').action,'add-provider');
 const s2=fixture();s2.providers[0].enabled=false;assert.equal(clientReadiness(s2,'claude').reason,'providers_disabled');assert.equal(providerClientStatus(s2.providers[0],'claude').selectable,false);
});
test('direct mode does not count models belonging to an inactive supplier',()=>{
 const s=fixture();s.providers[0].models[1].clients=['claude'];s.clients.claude.mode='direct';assert.equal(clientReadiness(s,'claude').reason,'provider_unselected');s.clients.claude.activeProviderId=s.providers[0].id;assert.equal(clientReadiness(s,'claude').canSync,true);
});
test('runtime and client version checks prevent ambiguous grey states',()=>{
 const s=fixture();s.providers[0].models[1].clients=['claude'];s.clients.claude.providerIds=[s.providers[0].id];
 s.runtime.running=false;assert.equal(clientReadiness(s,'claude').reason,'gateway_stopped');s.runtime.running=true;
 delete s.clientsDetected.claude;assert.equal(clientReadiness(s,'claude').reason,'detecting');
 s.clientsDetected.claude={installed:false};assert.equal(clientReadiness(s,'claude').reason,'client_missing');
 s.clientsDetected.claude={installed:true,version:'版本检测失败'};assert.equal(clientReadiness(s,'claude').reason,'version_unsupported');
 s.clientsDetected.claude={installed:true,version:'2.1.100'};assert.equal(clientReadiness(s,'claude').reason,'version_unsupported');
});
test('readiness computes without mutating selections or activating candidates',()=>{
 const s=fixture(),before=structuredClone(s);for(const c of ['codex','claude','opencode'])clientReadiness(s,c);assert.deepEqual(s,before);
});
