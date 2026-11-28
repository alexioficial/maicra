import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

function loadTheme(saved: string | null, darkSystem: boolean, storageBlocked = false) {
  const root = { dataset: {} as Record<string, string> };
  let chromeColor = '';
  runInNewContext(readFileSync(new URL('../public/theme.js', import.meta.url), 'utf8'), {
    document: {
      documentElement: root,
      querySelector: () => ({ setAttribute: (_name: string, value: string) => { chromeColor = value; } }),
    },
    localStorage: { getItem: () => { if (storageBlocked) throw new Error('Storage blocked'); return saved; } },
    window: { matchMedia: () => ({ matches: darkSystem }) },
  });
  return { theme: root.dataset.theme, chromeColor };
}

test('the saved theme takes priority over the system before the app loads', () => {
  assert.deepEqual(loadTheme('light', true), { theme: 'light', chromeColor: '#f1f2ec' });
  assert.deepEqual(loadTheme('dark', false), { theme: 'dark', chromeColor: '#090a08' });
});

test('new and invalid preferences follow the system theme', () => {
  assert.equal(loadTheme(null, true).theme, 'dark');
  assert.equal(loadTheme(null, false).theme, 'light');
  assert.equal(loadTheme('invalid', true).theme, 'dark');
});

test('the initial theme still loads when browser storage is blocked', () => {
  assert.equal(loadTheme(null, true, true).theme, 'dark');
  assert.equal(loadTheme(null, false, true).theme, 'light');
});
