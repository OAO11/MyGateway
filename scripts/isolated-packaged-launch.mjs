// Test-only launcher: isolate AppData before the unchanged packaged main module runs.
import {chromium} from 'playwright';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {EventEmitter} from 'node:events';

export async function launchIsolatedPackaged({executablePath, env, appData, beforeMain}) {
 fs.mkdirSync(appData, {recursive: true});
 const child = spawn(executablePath, ['--inspect-brk=0', '--remote-debugging-port=0'], {env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
 const events = new EventEmitter();
 let output = '', socket, browser, requestId = 0;
 const pending = new Map();
 const exited = new Promise(resolve => child.once('exit', resolve));
 for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => {output += chunk.toString(); events.emit('output');});
 function waitFor(pattern) {
  return new Promise((resolve, reject) => {
   const timer = setTimeout(() => finish(new Error('Packaged application startup timed out')), 45000);
   const inspect = () => {const match = output.match(pattern); if (match) finish(null, match[1]);};
   const onExit = () => finish(new Error('Packaged application exited before startup completed'));
   function finish(error, value) {clearTimeout(timer); events.off('output', inspect); child.off('exit', onExit); error ? reject(error) : resolve(value);}
   events.on('output', inspect); child.once('exit', onExit); inspect();
  });
 }
 function send(method, params = {}) {
  return new Promise((resolve, reject) => {
   const id = ++requestId;
   const timer = setTimeout(() => {pending.delete(id); reject(new Error('Inspector request timed out: ' + method));}, 45000);
   pending.set(id, {resolve: result => {clearTimeout(timer); resolve(result);}, reject: error => {clearTimeout(timer); reject(error);}});
   socket.send(JSON.stringify({id, method, params}));
  });
 }
 async function evaluate(expression) {
  const result = await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true});
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result.value;
 }
 try {
  const endpoint = await waitFor(/Debugger listening on (ws:\/\/[^\s]+)/);
  socket = new WebSocket(endpoint);
  socket.addEventListener('message', event => {
   const message = JSON.parse(event.data);
   const callback = pending.get(message.id);
   if (callback) {pending.delete(message.id); message.error ? callback.reject(new Error(message.error.message)) : callback.resolve(message.result);}
   else if (message.method) events.emit(message.method, message.params);
  });
  await new Promise((resolve, reject) => {socket.addEventListener('open', resolve, {once: true}); socket.addEventListener('error', reject, {once: true});});
  await send('Debugger.enable');
  const paused = new Promise(resolve => events.once('Debugger.paused', resolve));
  await send('Runtime.runIfWaitingForDebugger');
  const frame = (await paused).callFrames[0];
  // Workers must not inherit the launch-only pause, or database readiness never resolves.
  const expression = `globalThis.__dashboardThreads = process.getBuiltinModule('node:worker_threads');globalThis.__dashboardWorker = globalThis.__dashboardThreads.Worker;globalThis.__dashboardThreads.Worker = class extends globalThis.__dashboardWorker {constructor(file, options) {super(file, {...options, execArgv: []});}};process.getBuiltinModule('node:module').syncBuiltinESMExports();globalThis.__dashboardElectron = process.getBuiltinModule('node:module').createRequire(${JSON.stringify(path.join(path.dirname(executablePath), 'bootstrap.cjs'))})('electron');globalThis.__dashboardElectron.app.setPath('appData',${JSON.stringify(appData)});${beforeMain ? '(' + beforeMain.toString() + ')(globalThis.__dashboardElectron);' : ''}globalThis.__dashboardElectron.app.getPath('appData')`;
  const isolated = await send('Debugger.evaluateOnCallFrame', {callFrameId: frame.callFrameId, expression, returnByValue: true});
  if (isolated.exceptionDetails || isolated.result.value !== appData) throw new Error('Could not isolate packaged AppData before startup');
  await send('Debugger.resume');
  await send('Debugger.disable');
  browser = await chromium.connectOverCDP(await waitFor(/DevTools listening on (ws:\/\/[^\s]+)/));
  return {
   async firstWindow() {const context = browser.contexts()[0]; return context.pages()[0] || await context.waitForEvent('page');},
   async evaluate(fn, argument) {return evaluate(`(${fn.toString()})(globalThis.__dashboardElectron,${JSON.stringify(argument) ?? 'undefined'})`);},
   async close() {
    await browser.close().catch(() => {});
    try {await evaluate('setImmediate(() => {globalThis.__dashboardElectron.app.quit(); setTimeout(() => globalThis.__dashboardElectron.app.exit(0), 3000).unref();}); true');} finally {socket.close();}
    let timer;
    try {await Promise.race([exited, new Promise((_, reject) => {timer = setTimeout(() => reject(new Error('Packaged application did not exit: ' + output.slice(-1500))), 30000);})]);} finally {clearTimeout(timer); await browser.close().catch(() => {});}
   }
  };
 } catch (error) {
  socket?.close();
  if (child.exitCode === null) child.kill();
  await browser?.close().catch(() => {});
  throw error;
 }
}
