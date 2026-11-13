import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

test('provider editor supports up to twenty keys on one upstream account',()=>{
 const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
 assert.match(html,/provider-key-list/);
 assert.match(html,/最多添加20个 API Key/);
});

test('every key row hides the native reveal button and saved keys can be kept or removed',()=>{
 const css=readFileSync(new URL('../src/renderer/ui-refinements.css',import.meta.url),'utf8');
 assert.match(css,/\.provider-key-field input::-ms-reveal/);
 assert.doesNotMatch(css,/#provider-api-key\s*\{/);
 const app=readFileSync(new URL('../src/renderer/app.ts',import.meta.url),'utf8');
 assert.match(app,/keepKeys:savedProviderKeyRows\(\)/);
});
