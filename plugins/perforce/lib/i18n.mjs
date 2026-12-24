// 界面文字，与清单共用 `locales/` 中的文件。

import { readFileSync } from 'node:fs';

let texts = load('en-US');

function load(name) {
  return JSON.parse(readFileSync(new URL(`../locales/${name}.json`, import.meta.url), 'utf8'));
}

/** 切换到 Winc 的界面语言 `locale`，没有对应的翻译时使用英文。 */
export function setLocale(locale) {
  texts = locale?.toLowerCase().startsWith('zh') ? { ...load('en-US'), ...load('zh-CN') } : load('en-US');
}

/** 返回 `key` 的文字，`{name}` 换成 `values` 中的值。 */
export function t(key, values = {}) {
  const text = texts[key] ?? key;
  return text.replace(/\{(\w+)\}/g, (whole, name) => values[name] ?? whole);
}
