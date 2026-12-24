// 检查随插件发布的内容：清单列出了全部模块，界面文字在每种语言中都齐全。

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

const ROOT = new URL('../plugins/perforce/', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), 'utf8');
const manifest = JSON.parse(read('plugin.json'));
const modules = readdirSync(new URL('lib', ROOT)).map((name) => `lib/${name}`);

test('every module is packed', () => {
  assert.deepEqual(manifest.main.files, modules.sort());
});

test('both languages have every text that is used, and no others', () => {
  const [chinese, english] = ['zh-CN', 'en-US'].map((name) => JSON.parse(read(`locales/${name}.json`)));
  assert.deepEqual(Object.keys(chinese), Object.keys(english));
  const placeholders = (text: string) => [...text.matchAll(/\{\w+\}/g)].map(String).sort();
  for (const key of Object.keys(chinese)) assert.deepEqual(placeholders(chinese[key]), placeholders(english[key]), key);

  const source = modules.map(read).join('\n');
  const used = [...JSON.stringify(manifest).matchAll(/%([\w.]+)%/g)].map(([, key]) => key);
  for (const [, call] of source.matchAll(/\bt\(((?:[^()]|\([^()]*\))*)\)/g)) {
    for (const [, key] of call.matchAll(/'([a-z]\w*(?:\.\w+)?)'/g)) used.push(key);
  }
  assert.deepEqual([...new Set(used)].sort(), Object.keys(english).sort());
});
