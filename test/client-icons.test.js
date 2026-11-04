import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {APP_IDS} from '../src/core/client-registry.js';
import {clientIcon} from '../src/renderer/client-icons.js';
const directory=new URL('../assets/clients/',import.meta.url);
const manifest=JSON.parse(fs.readFileSync(new URL('sources.json',directory),'utf8'));
test('every npm client ships an identified original official image with an intact source digest',()=>{
 assert.deepEqual(manifest.icons.map(x=>x.client),APP_IDS);
 for(const image of manifest.icons){const bytes=fs.readFileSync(new URL(image.file,directory));assert.equal(bytes.length,image.bytes);assert.equal(createHash('sha256').update(bytes).digest('hex'),image.sha256,image.client);assert.equal(image.unmodified,true);assert.equal(new URL(image.sourceUrl).protocol,'https:');assert.equal(new URL(image.officialPage).protocol,'https:');if(image.file.endsWith('.svg')){assert.match(bytes.toString(),/<svg\b/);assert.doesNotMatch(bytes.toString(),/<script|<foreignObject|(?:href|src)=["']https?:/i);}else if(image.file.endsWith('.png'))assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');else if(image.file.endsWith('.ico'))assert.equal(bytes.subarray(0,4).toString('hex'),'00000100');else if(image.file.endsWith('.jpg'))assert.equal(bytes.subarray(0,3).toString('hex'),'ffd8ff');}
});
test('shared client marks load packaged images locally and unknown names cannot borrow another brand or inject markup',()=>{
 for(const image of manifest.icons){const html=clientIcon(image.client),match=html.match(/<img src="([^"]+)"/);assert.ok(match,image.client);assert.equal(match[1],new URL(image.file,directory).href);assert.ok(html.includes('data-cli-icon="'+image.client+'"'));assert.ok(html.includes('alt=""'));assert.ok(!html.includes('<svg'));}
 for(const unknown of ['unknown','omp','hermes','claude-desktop','antigravity','opencode" onerror="alert(1)','__proto__'])assert.equal(clientIcon(unknown),'');
});
