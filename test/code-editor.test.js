import {test} from 'node:test';
import assert from 'node:assert/strict';
import {highlightJavaScript} from '../src/renderer/code-editor.js';
test('source highlighting cannot create script, image or event-handler markup',()=>{
 const result=highlightJavaScript('// <img src=x onerror=alert(1)>\nconst payload="</span><script>alert(1)</script>";');
 assert.ok(!result.includes('<img'));assert.ok(!result.includes('<script'));assert.ok(result.includes('&lt;script&gt;'));assert.ok(result.includes('code-comment'));assert.ok(result.includes('code-string'));
});
test('source highlighting preserves all source characters including templates and Unicode',()=>{
 const source='const 消息 = `你好 <world>`;\n/* a > b */\nreturn 42;';
 const result=highlightJavaScript(source).replace(/<[^>]*>/g,'').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/&amp;/g,'&');
 assert.equal(result,source+'\n');
});
