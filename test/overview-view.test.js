import {test} from 'node:test';
import assert from 'node:assert/strict';
import {defaultState} from '../src/core/domain.js';
import {createOverviewView} from '../src/renderer/overview-view.js';

const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[char]));
function render(state) {
 return createOverviewView({getState: () => state, esc, icon: () => '', clientLogo: () => '', syncBadge: () => '', providerTable: providers => providers.map(provider => esc(provider.name)).join(',')}).render();
}
function metric(html, page) {
 const card = html.match(new RegExp('class="stat stat-link"[^>]*data-page="' + page + '"[\\s\\S]*?<span class="stat-value">(\\d+)<small>([^<]+)'));
 assert.ok(card, 'metric for ' + page);
 return [Number(card[1]), card[2]];
}

test('overview counts listed models only from enabled suppliers and keeps requests independent of history', () => {
 const state = defaultState();
 state.runtime = {requestCount: 19};
 state.providers = [
  {id: 'enabled', name: 'Enabled', enabled: true, protocols: [], models: [{id: 'visible'}, {id: 'hidden', listed: false}]},
  {id: 'disabled', name: 'Disabled', enabled: false, protocols: [], models: [{id: 'disabled-model'}]}
 ];
 const before = structuredClone(state);
 const html = render(state);
 assert.deepEqual(metric(html, 'providers'), [2, '个']);
 assert.deepEqual(metric(html, 'models'), [1, '个']);
 assert.deepEqual(metric(html, 'global-logs'), [19, '次']);
 assert.deepEqual(state, before);
});

test('overview shows optional Pi when relevant and counts only visible successfully synced clients', () => {
 const state = defaultState();
 state.runtime = {};
 state.syncStatus = {codex: {dirty: false}, claude: {dirty: true}, removed: {dirty: false}};
 let html = render(state);
 assert.deepEqual(metric(html, 'clients'), [1, '/ 3']);
 assert.ok(!html.includes('data-client-card="pi"'));
 state.clientsDetected = {pi: {installed: true, version: '1.0.0'}};
 state.syncStatus.pi = {dirty: false};
 html = render(state);
 assert.deepEqual(metric(html, 'clients'), [2, '/ 4']);
 assert.ok(html.includes('data-client-card="pi"'));
});

test('missing clients offer installation and detected versions and update errors remain escaped', () => {
 const state = defaultState();
 state.runtime = {};
 state.clientsDetected = {codex: {installed: false}, claude: {installed: true, version: '<img src=x>'}};
 state.clientUpdates = {claude: {status: 'check-error', error: '<script>fixture</script>'}};
 const html = render(state);
 assert.ok(html.includes('尚未安装'));
 assert.ok(html.includes('前往安装'));
 assert.ok(html.includes('&lt;img src=x&gt;'));
 assert.ok(html.includes('&lt;script&gt;fixture&lt;/script&gt;'));
 assert.ok(!html.includes('<script>'));
 assert.ok(!html.includes('<img src=x>'));
});

test('provider preview replaces the welcome state and limits its rows to four suppliers', () => {
 const state = defaultState();
 state.runtime = {};
 assert.ok(render(state).includes('overview-empty'));
 state.providers = Array.from({length: 5}, (_, i) => ({id: String(i), name: 'Supplier-' + i, enabled: true, protocols: [], models: []}));
 const html = render(state);
 assert.ok(!html.includes('overview-empty'));
 assert.ok(html.includes('Supplier-3'));
 assert.ok(!html.includes('Supplier-4'));
 assert.deepEqual(metric(html, 'providers'), [5, '个']);
});
