import assert from 'node:assert/strict';
import test from 'node:test';
import {PAGINATION_PAGE_SIZES,renderPagination} from '../src/renderer/pagination.ts';

test('shared pagination renders the supported page sizes in order',()=>{
 assert.deepEqual(PAGINATION_PAGE_SIZES,[10,20,50,100,200]);
 const markup=renderPagination({summary:'',page:1,pageCount:1,pageSize:20});
 assert.deepEqual([...markup.matchAll(/<option value="(\d+)"/g)].map(match=>Number(match[1])),PAGINATION_PAGE_SIZES);
});
