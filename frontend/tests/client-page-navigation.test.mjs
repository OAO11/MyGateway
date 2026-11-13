import assert from 'node:assert/strict';
import test from 'node:test';
import {clientPageMarkupForNavigation} from '../src/features/clients/client-page-navigation.ts';

test('leaving the clients page replaces the cached expanded markup with a collapsed version',()=>{
 const calls=[];
 const markup=clientPageMarkupForNavigation('clients','providers',{
  captureDraft:()=>calls.push('capture'),
  collapse:()=>calls.push('collapse'),
  render:()=>'<details data-client-config="codex"></details>'
 });
 assert.deepEqual(calls,['capture','collapse']);
 assert.equal(markup,'<details data-client-config="codex"></details>');
});

test('entering the clients page refreshes cached markup in the collapsed state',()=>{
 const calls=[];
 const markup=clientPageMarkupForNavigation('overview','clients',{
  captureDraft:()=>calls.push('capture'),
  collapse:()=>calls.push('collapse'),
  render:()=>'<details data-client-config="codex"></details>'
 });
 assert.deepEqual(calls,['collapse']);
 assert.equal(markup,'<details data-client-config="codex"></details>');
});

test('navigation between other pages leaves client markup untouched',()=>{
 const markup=clientPageMarkupForNavigation('overview','providers',{
  captureDraft:()=>assert.fail('client draft must not be captured'),
  collapse:()=>assert.fail('client panels must not be changed'),
  render:()=>assert.fail('client markup must not be refreshed')
 });
 assert.equal(markup,undefined);
});
