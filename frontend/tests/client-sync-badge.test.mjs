import assert from 'node:assert/strict';
import test from 'node:test';
import {clientSyncBadge} from '../src/features/clients/client-sync-badge.ts';

const esc=value=>String(value??'');

test('only the client currently being auto-synced is marked as syncing',()=>{
 const state={runtime:{autoSync:{running:true,currentClient:'codex'}},syncStatus:{}};
 assert.match(clientSyncBadge(state,'codex',esc),/配置同步中/);
 assert.match(clientSyncBadge(state,'claude',esc),/尚未接入/);
});

test('unconfigured clients remain unconnected during another client sync',()=>{
 const state={runtime:{autoSync:{running:true,currentClient:'codex'}},syncStatus:{claude:{dirty:true}}};
 assert.match(clientSyncBadge(state,'claude',esc),/待重新同步/);
 assert.doesNotMatch(clientSyncBadge(state,'claude',esc),/配置同步中/);
});

test('stored sync success and errors take precedence when no client is syncing',()=>{
 const state={runtime:{autoSync:{running:false}},syncStatus:{codex:{dirty:false},claude:{dirty:true,lastError:'write failed'}}};
 assert.match(clientSyncBadge(state,'codex',esc),/已同步/);
 assert.match(clientSyncBadge(state,'claude',esc),/配置同步未完成/);
});
