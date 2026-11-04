import {_electron as electron} from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {seedPackagedData} from './packaged-fixture.mjs';
import {launchIsolatedPackaged} from './isolated-packaged-launch.mjs';

const base = path.resolve('.test-artifacts');
fs.mkdirSync(base, {recursive: true});
const root = fs.mkdtempSync(path.join(base, 'dashboard-'));
const captures = path.join(root, 'screenshots');
const prefix = path.join(root, 'fixture-prefix');
const home = path.join(root, 'clients');
fs.mkdirSync(captures);
const executable = process.env.MY_GATEWAY_DASHBOARD_EXE;
const versions = {codex: '0.164.0', claude: '2.1.317', opencode: '1.19.5'};
const packages = {codex: '@openai/codex', claude: '@anthropic-ai/claude-code', opencode: 'opencode-ai'};
for (const [client, pkg] of Object.entries(packages)) {
 const directory = path.join(prefix, 'node_modules', pkg);
 fs.mkdirSync(path.join(directory, 'bin'), {recursive: true});
 fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({name: pkg, version: versions[client], bin: {[client]: 'bin/cli.cjs'}}));
 fs.writeFileSync(path.join(directory, 'bin/cli.cjs'), "console.log(require('../package.json').version);");
 fs.writeFileSync(path.join(prefix, client + '.cmd'), `@echo off\r\n"${process.execPath}" "%~dp0node_modules\\${pkg.replaceAll('/', '\\')}\\bin\\cli.cjs" %*\r\n`);
}
if (executable) {
 assert.ok(fs.realpathSync(executable).toLowerCase().startsWith(base.toLowerCase() + path.sep), 'packaged tests must use an isolated executable');
 await seedPackagedData(path.dirname(executable));
}
const env = {...process.env, PATH: prefix + path.delimiter + process.env.PATH, MY_GATEWAY_TEST_DATA: root, CODEX_HOME: path.join(home, '.codex'), CLAUDE_CONFIG_DIR: path.join(home, '.claude'), OPENCODE_CONFIG: path.join(home, 'opencode.json'), OPENCODE_DATA_DIR: path.join(home, 'open-data'), PI_CODING_AGENT_DIR: path.join(home, '.pi/agent')};
const report = {passed: false, kind: executable ? 'packaged' : 'source', root, captures, checks: [], layouts: [], errors: []};
let app, page;
const check = text => {report.checks.push(text); console.log('PASS', text);};
const invoke = (method, payload) => page.evaluate(({method, payload}) => window.gateway.invoke(method, payload), {method, payload});
const navigate = async target => {
 await page.locator('.nav[data-page="' + target + '"]').click();
 await page.waitForFunction(target => document.body.dataset.page === target, target);
};
async function screenshot(name) {await page.screenshot({path: path.join(captures, name + '.png')});}
async function freePort() {
 const server = net.createServer();
 await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
 const port = server.address().port;
 await new Promise(resolve => server.close(resolve));
 return port;
}
try {
 app = executable ? await launchIsolatedPackaged({executablePath: executable, env, appData: path.join(root, 'appdata')}) : await electron.launch({args: ['.'], env});
 page = await app.firstWindow();
 page.setDefaultTimeout(30000);
 page.on('pageerror', error => report.errors.push(error.message));
 await page.waitForSelector('.overview-dashboard h1');
 const snapshot = await invoke('snapshot');
 assert.ok(snapshot.runtime.dataDir.toLowerCase().startsWith((executable ? path.dirname(executable) : root).toLowerCase()));
 await invoke('saveGatewayPort', await freePort());
 if (!(await invoke('snapshot')).runtime.running) await invoke('toggleGateway');
 await page.waitForFunction(() => !document.querySelector('#runtime').classList.contains('off') && !document.querySelector('.error-banner'));
 await app.evaluate(({app, BrowserWindow}, versions) => {
  const path = process.getBuiltinModule('node:path');
  const require = process.getBuiltinModule('node:module').createRequire(path.join(app.getAppPath(), 'src/desktop/main.cjs'));
  const {ClientUpdates} = require('../core/client-updates.js');
  const original = ClientUpdates.prototype.check;
  ClientUpdates.prototype.check = async function (...args) {
   if (this.checking) await this.checking;
   this.latest = async client => client === 'codex' ? '0.166.0' : versions[client] || '1.0.0';
   this.run = async () => {throw new Error('UI verification never installs a real client');};
   return original.apply(this, args);
  };
  BrowserWindow.getAllWindows()[0].webContents.setBackgroundThrottling(false);
 }, versions);
 await invoke('checkClientUpdates');
 await page.waitForSelector('[data-client-update="codex"].available');
 assert.ok((await page.locator('[data-client-update="claude"]').textContent()).includes('当前已是最新稳定版'));
 assert.equal(await page.locator('.overview-dashboard .stats .stat').count(), 4);
 assert.equal(await page.locator('.nav').count(), 9);
 assert.ok(await page.locator('[data-action="update-all-clients"]').isEnabled());
 check('real snapshot, running gateway, four metrics, three client versions and available/current update states');

 for (const [width, height, zoom] of [[1260, 1180, 1], [1260, 900, 1], [1060, 720, 1], [1500, 960, 1.25], [1260, 900, 1.25]]) {
  await app.evaluate(({BrowserWindow}, {width, height, zoom}) => {
   const window = BrowserWindow.getAllWindows()[0];
   window.setSize(width, height);
   window.webContents.setZoomFactor(zoom);
  }, {width, height, zoom});
  await page.waitForTimeout(150);
  const metrics = await page.evaluate(() => {
   const content = document.querySelector('#content');
   const cards = [...document.querySelectorAll('[data-client-card]')];
   const bounds = element => {const box = element.getBoundingClientRect(); return {left: box.left, top: box.top, right: box.right, bottom: box.bottom, width: box.width, height: box.height};};
   return {viewport: {width: innerWidth, height: innerHeight}, contentWidth: content.clientWidth, scrollWidth: content.scrollWidth, documentWidth: document.documentElement.scrollWidth, cards: cards.map(bounds), updates: [...document.querySelectorAll('.client-card > .client-update')].map(bounds), headings: [...document.querySelectorAll('.client-card-bottom')].map(bounds), sidebar: bounds(document.querySelector('.version')), providerBottom: bounds(document.querySelector('.overview-providers')).bottom, badImages: [...document.images].filter(image => image.complete && !image.naturalWidth).map(image => image.src)};
  });
  assert.ok(metrics.scrollWidth <= metrics.contentWidth + 1, 'dashboard horizontal overflow');
  assert.ok(metrics.documentWidth <= metrics.viewport.width + 1, 'window horizontal overflow');
  assert.ok(metrics.cards.every(card => card.width > 200 && card.right <= metrics.viewport.width + 1));
  assert.ok(metrics.updates.every(update => update.height >= 76 && update.height < 145), 'update panels must stay compact');
  assert.ok(metrics.sidebar.bottom <= metrics.viewport.height + 1, 'sidebar version remains visible');
  assert.deepEqual(metrics.badImages, []);
  if (width === 1260 && height === 1180) {
   assert.ok(metrics.providerBottom < metrics.viewport.height, 'full reference composition fits tall windows');
   assert.ok(metrics.headings.every(heading => Math.abs(heading.top - metrics.headings[0].top) < 1), 'client footers align');
  }
  report.layouts.push({width, height, zoom, ...metrics});
  await screenshot(`overview-${width}x${height}-${zoom * 100}`);
 }
 check('five window/zoom combinations fit without horizontal overflow; compact updates, aligned card footers and reachable sidebar');
 await app.evaluate(({BrowserWindow}) => {const window = BrowserWindow.getAllWindows()[0]; window.setSize(1260, 1180); window.webContents.setZoomFactor(1);});
 await page.waitForTimeout(200);

 for (const [index, target] of ['providers', 'models', 'clients', 'global-logs'].entries()) {
  console.log('CHECK metric navigation', target);
  await page.locator('.stats .stat').nth(index).click();
  await page.waitForFunction(target => document.body.dataset.page === target, target);
  assert.equal(await page.locator('.nav[aria-current="page"]').getAttribute('data-page'), target);
  await navigate('overview');
 }
 check('each metric opens its actual page and updates active navigation');
 for (const selector of ['.overview-heading [data-action="add"]', '.overview-empty [data-action="add"]']) {
  await page.locator(selector).click();
  await page.waitForSelector('#provider-dialog[open]');
  await page.locator('#cancel-dialog').click();
 }
 assert.equal((await invoke('snapshot')).providers.length, 0);
 await page.locator('[data-action="update-all-clients"]').click();
 await page.waitForFunction(() => document.querySelector('#action-dialog').open && document.querySelector('#action-dialog').dataset.phase === 'ready');
 assert.ok((await page.locator('#delete-text').textContent()).includes('Codex'));
 await page.locator('#delete-cancel').click();
 await page.waitForFunction(() => !document.querySelector('#action-dialog').open);
 assert.equal((await invoke('snapshot')).clientUpdates.codex.status, 'available');
 check('both add-provider entries open the real dialog; bulk update confirmation cancels without installing');

 const saved = await invoke('saveProvider', {name: '界面验收供应商', baseUrl: 'http://127.0.0.1:1/v1', key: 'DASHBOARD_FIXTURE_ONLY', protocols: ['responses', 'messages', 'chat'], models: [], enabled: true});
 await page.waitForFunction(() => document.querySelector('.overview-providers .count').textContent === '1');
 assert.ok((await page.locator('.overview-provider-list').textContent()).includes('界面验收供应商'));
 assert.equal(await page.locator('.overview-empty').count(), 0);
 await screenshot('overview-with-provider');
 check('saving a real provider replaces the empty state and updates both provider counts');
 await page.locator('#gateway-toggle').click();
 await page.waitForFunction(() => document.querySelector('#runtime').classList.contains('off'));
 await page.locator('#gateway-toggle').click();
 await page.waitForFunction(() => !document.querySelector('#runtime').classList.contains('off'));
 assert.deepEqual(report.errors, []);
 assert.ok(saved.id);
 report.passed = true;
 check('gateway power control still stops and restarts the local service; no renderer errors');
} catch (error) {
 report.failure = error.stack;
 if (page && !page.isClosed()) report.failureContext = await page.evaluate(() => ({page: document.body.dataset.page, toast: document.querySelector('#toast')?.textContent, dialog: document.querySelector('#action-dialog')?.open, active: document.querySelector('.nav.active')?.dataset.page}));
 if (page && !page.isClosed()) await screenshot('failure');
 throw error;
} finally {
 fs.writeFileSync(path.join(root, 'report.json'), JSON.stringify(report, null, 2));
 fs.writeFileSync(path.join(base, executable ? 'dashboard-packaged-report.json' : 'dashboard-source-report.json'), JSON.stringify(report, null, 2));
 if (app) await app.close();
 console.log('Dashboard report:', root);
}
