import {test} from 'node:test';
import assert from 'node:assert/strict';
import {validateReleaseVersion} from '../scripts/validate-release-tag.mjs';
const valid={tag:'v0.3.7',version:'0.3.7',lockVersion:'0.3.7',rootVersion:'0.3.7'};
test('release tag must match all package versions',()=>{
 assert.equal(validateReleaseVersion(valid),'0.3.7');
 for(const field of ['version','lockVersion','rootVersion']) {
  assert.throws(()=>validateReleaseVersion({...valid,[field]:'0.3.8'}),/must match/);
 }
});
test('release entry rejects branches, invalid tags and shell text',()=>{
 for(const tag of [undefined,'main','0.3.7','refs/tags/v0.3.7','v0.3.7-beta','v0.3.7;exit','v0.3.7\n']) {
  assert.throws(()=>validateReleaseVersion({...valid,tag}),/must be/);
 }
});
