import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

test('provider editor explains how to keep separate keys for the same upstream URL',()=>{
 const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
 assert.match(html,/同一上游地址可添加多个供应商条目/);
 assert.match(html,/用不同名称区分账号/);
});
