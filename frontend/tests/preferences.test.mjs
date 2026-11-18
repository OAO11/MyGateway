import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_MENU_ORDER, MENU_ITEMS, normalizeMenuOrder, validateMenuOrder } from '../src/core/preferences.ts';

test('Client Statusline is a first-class menu item and can be reordered', () => {
  assert.equal(MENU_ITEMS.find(item => item.id === 'statusline')?.label, '客户端状态栏');
  assert.ok(DEFAULT_MENU_ORDER.includes('statusline'));
  const reordered = [...DEFAULT_MENU_ORDER].reverse();
  assert.deepEqual(validateMenuOrder(reordered), reordered);
});

test('menu preferences from before Client Statusline was added remain valid', () => {
  const oldOrder = ['settings', 'overview', 'providers', 'models', 'clients', 'global-logs', 'sessions', 'scripts', 'usage'];
  const normalized = normalizeMenuOrder(oldOrder);
  assert.equal(normalized.length, MENU_ITEMS.length);
  assert.equal(normalized.filter(id => id === 'statusline').length, 1);
  assert.equal(normalized[0], 'settings');
});
