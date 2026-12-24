// 估计文字的宽度并据此截短，以字号为单位。界面字体不等宽，插件也无法量取，只能按各类字符分档，取值偏大
// 以免折行。

const WIDTHS: [kind: RegExp, width: number][] = [
  [/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60]/, 1],
  [/\s/, 0.3],
  [/[fijlrtI.,:;'|!()[\]/\\·-]/, 0.37],
  [/[mwMW@%…]/, 0.92],
];
const widthOf = (char: string) => WIDTHS.find(([kind]) => kind.test(char))?.[1] ?? 0.62;

export const width = (content: string) => [...content].reduce((total, char) => total + widthOf(char), 0);

/** 截短到宽度 `max`，末尾写作省略号。 */
export function clipWidth(content: string, max: number): string {
  if (width(content) <= max) return content;
  let kept = '';
  let used = widthOf('…');
  for (const char of content) {
    used += widthOf(char);
    if (used > max) break;
    kept += char;
  }
  return `${kept}…`;
}

/** 从开头截短到宽度 `max`，剩下的从某一级目录开始。 */
export function clipStart(folder: string, max: number): string {
  if (width(folder) <= max) return folder;
  const parts = folder.split(/[\\/]/);
  const separator = folder.includes('\\') ? '\\' : '/';
  let kept = '';
  while (parts.length) {
    const next = kept ? `${parts.at(-1)}${separator}${kept}` : (parts.at(-1) ?? '');
    if (width(`…${separator}${next}`) > max) break;
    kept = next;
    parts.pop();
  }
  return kept ? `…${separator}${kept}` : '';
}
