import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {applyPageContext} from '../src/renderer/page-context.ts';

test('page styles and breadcrumb switch synchronously with navigation context',()=>{
 const events=[];
 const body={dataset:{}};
 const breadcrumb={textContent:''};
 Object.defineProperty(body.dataset,'page',{set(value){events.push('page:'+value);}});
 Object.defineProperty(breadcrumb,'textContent',{set(value){events.push('breadcrumb:'+value);}});

 applyPageContext('clients',{body,breadcrumb,names:{clients:'客户端'}});

 assert.deepEqual(events,['page:clients','breadcrumb:客户端']);
 const source=readFileSync(new URL('../src/renderer/app.ts',import.meta.url),'utf8');
 const navigation=source.slice(source.indexOf('function navigate('),source.indexOf('\nfunction renderNow'));
 assert.ok(navigation.indexOf('applyPageContext(page')<navigation.indexOf('reactModules.update('));
});
