import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

test('provider editor supports up to twenty keys on one upstream account',()=>{
 const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
 assert.match(html,/provider-key-list/);
 assert.match(html,/最多添加20个 API Key/);
});
