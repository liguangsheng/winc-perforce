// 界面文字，与清单共用 `locales/` 中的文件。

import { readFileSync } from 'node:fs';

import type english from '../locales/en-US.json';

/** 界面文字的键，写错时类型检查会报告。 */
export type TextKey = keyof typeof english;

let texts = load('en-US');

function load(name: string): Record<string, string> {
  return JSON.parse(readFileSync(new URL(`../locales/${name}.json`, import.meta.url), 'utf8'));
}

/** 切换到 Winc 的界面语言 `locale`，没有对应的翻译时使用英文。 */
export function setLocale(locale: string): void {
  texts = locale?.toLowerCase().startsWith('zh') ? { ...load('en-US'), ...load('zh-CN') } : load('en-US');
}

/** 返回 `key` 的文字，`{name}` 换成 `values` 中的值。 */
export function t(key: TextKey, values: Record<string, string | number> = {}): string {
  const text = texts[key] ?? key;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => String(values[name] ?? whole));
}
