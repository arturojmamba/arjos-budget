import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { SETTINGS_CARDS, SETTINGS_TABS, settingsPlace } from '../web/settingsTabs.ts';

const root = path.resolve(import.meta.dirname, '..');
const read = (f: string) => fs.readFileSync(path.join(root, f), 'utf8');

test('every tab name from before the sections were combined still opens the right one', () => {
  const was: Record<string, [string, string?]> = {
    profile: ['general'], appearance: ['general', 'appearance'], display: ['general', 'display'], lock: ['privacy'],
    devices: ['iphone'], applepay: ['iphone', 'capture'], notifications: ['notifications'], budgeting: ['general', 'budgeting'],
    trading212: ['trading212'], data: ['data'], about: ['about'], whatsnew: ['about', 'whatsnew'], guide: ['guide'],
  };
  for (const [name, [tab, card]] of Object.entries(was)) {
    const at = settingsPlace(name);
    assert.deepEqual([at.tab, at.card], [tab, card], name);
  }
  for (const odd of [null, '', 'nope', 'constructor']) assert.deepEqual(settingsPlace(odd), { tab: 'general' });
});

test('every link into Settings names a section or card that exists, and every card it scrolls to is there', () => {
  const known = new Set([...SETTINGS_TABS.map((t) => t.key as string), ...Object.keys(SETTINGS_CARDS)]);
  const files = ['web', 'server', 'electron'].flatMap((d) => (fs.readdirSync(path.join(root, d), { recursive: true }) as string[])
    .filter((f) => /\.tsx?$/.test(f)).map((f) => path.join(d, f)));
  let links = 0;
  for (const f of files) {
    for (const m of read(f).matchAll(/\/settings(?:\?tab=|', \{ tab: ')(\w+)/g)) { links++; assert.ok(known.has(m[1]), `${f}: ${m[0]}`); }
  }
  assert.ok(links >= 8, `found ${links}`);
  const page = read('web/pages/Settings.tsx');
  for (const { card } of Object.values(SETTINGS_CARDS)) if (card) assert.ok(page.includes(`id="${card}"`), card);
});
