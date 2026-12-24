// p4 输出的解码与输入的编码。
//
// Unicode 模式的服务器以及 Linux、macOS 上一律是 UTF-8。Windows 上连接非 Unicode 模式的服务器时，
// 路径用系统的 ANSI 代码页，说明和文件内容则取决于提交者，UTF-8 与旧式编码可能并存。

import { TextDecoder } from 'node:util';

const LEGACY_BY_LANGUAGE: Partial<Record<string, string>> = {
  zh: 'gbk',
  'zh-TW': 'big5',
  'zh-HK': 'big5',
  'zh-MO': 'big5',
  'zh-Hant': 'big5',
  ja: 'shift_jis',
  ko: 'euc-kr',
  ru: 'windows-1251',
};
const MULTIBYTE = new Set<string | null>(['gbk', 'big5', 'shift_jis', 'euc-kr']);

/** 返回设置 `setting` 对应的旧式编码，`auto` 按操作系统的区域推断，只用 UTF-8 时为 `null`。 */
export function legacyEncoding(
  setting?: string,
  locale = Intl.DateTimeFormat().resolvedOptions().locale,
): string | null {
  if (setting && setting !== 'auto') return setting === 'utf-8' ? null : setting;
  const [language, ...rest] = locale.split('-');
  const tagged = rest.map((part) => LEGACY_BY_LANGUAGE[`${language}-${part}`]).find(Boolean);
  return tagged ?? LEGACY_BY_LANGUAGE[language] ?? 'windows-1252';
}

export class Codec {
  #strict = new TextDecoder('utf-8', { fatal: true });
  #lossy = new TextDecoder('utf-8');
  #legacy: TextDecoder | null;
  #multibyte: boolean;
  #table?: Map<string, number[]>;

  /** `legacy` 为 `null` 时只用 UTF-8。 */
  constructor(legacy: string | null = null) {
    this.#legacy = legacy ? new TextDecoder(legacy) : null;
    this.#multibyte = MULTIBYTE.has(legacy);
  }

  /** 解码路径和说明等较短的文字。 */
  decode(bytes: Uint8Array): string {
    // 「说」的 GBK 字节恰好也是合法的双字节 UTF-8。中日韩文字的 UTF-8 至少三个字节，
    // 只出现双字节序列时按旧式编码处理。
    if (this.#legacy && this.#multibyte && hasOnlyShortSequences(bytes)) return this.#legacy.decode(bytes);
    return this.decodeContent(bytes);
  }

  /** 解码文件的内容，与编辑器相同：合法的 UTF-8 一律按 UTF-8，例如只含有 © 的源代码。 */
  decodeContent(bytes: Uint8Array): string {
    try {
      return this.#strict.decode(bytes);
    } catch {
      return (this.#legacy ?? this.#lossy).decode(bytes);
    }
  }

  encode(text: string): Buffer {
    if (!this.#legacy || /^[\x00-\x7f]*$/.test(text)) return Buffer.from(text);
    this.#table ??= reverseTable(this.#legacy, this.#multibyte);
    const bytes: number[] = [];
    for (const char of text) {
      if (char.charCodeAt(0) < 0x80) bytes.push(char.charCodeAt(0));
      else bytes.push(...(this.#table.get(char) ?? [0x3f]));
    }
    return Buffer.from(bytes);
  }
}

function hasOnlyShortSequences(bytes: Uint8Array): boolean {
  let found = false;
  for (const byte of bytes) {
    if (byte >= 0xe0) return false;
    if (byte >= 0xc0) found = true;
  }
  return found;
}

/** Node 只能编码 UTF-8，逐个解码全部单字节和双字节序列得到反向的对照表。 */
function reverseTable(decoder: TextDecoder, multibyte: boolean): Map<string, number[]> {
  const table = new Map<string, number[]>();
  const add = (...bytes: number[]) => {
    const text = decoder.decode(Uint8Array.from(bytes));
    if ([...text].length === 1 && text !== '\ufffd' && !table.has(text)) table.set(text, bytes);
  };
  for (let lead = 0x80; lead <= 0xff; lead++) {
    add(lead);
    if (!multibyte) continue;
    for (let trail = 0x40; trail <= 0xfe; trail++) add(lead, trail);
  }
  return table;
}
