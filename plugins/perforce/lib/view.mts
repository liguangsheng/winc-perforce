// 插件页面的公共部分：合并重绘，并把控件的点击交给绘制时登记的操作。

import type { App } from './app.mts';
import type { BoxNode, ButtonNode, PageNode, Span, SvgNode, TextNode } from './protocol.mts';

/** 点击控件时执行的操作。 */
type Action = () => unknown;

export abstract class View {
  protected readonly app: App;
  #page: string;
  #tab: number | null = null;
  #scheduled = false;
  #actions = new Map<string, Action>();

  constructor(app: App, page: string) {
    this.app = app;
    this.#page = page;
  }

  /** 页面当前的内容。 */
  protected abstract render(): PageNode[];

  get visible(): boolean {
    return this.#tab !== null;
  }

  opened(tab: number): void {
    this.#tab = tab;
    this.invalidate();
  }

  closed(): void {
    this.#tab = null;
  }

  /** 稍后重绘一次，期间的多次调用合并。 */
  invalidate(): void {
    if (this.#scheduled || !this.visible) return;
    this.#scheduled = true;
    setTimeout(() => {
      this.#scheduled = false;
      if (this.#tab === null) return;
      this.#actions.clear();
      this.app.rpc.notify('winc/render', { page: this.#page, tab: this.#tab, nodes: this.render() });
    }, 15);
  }

  click(id: string): void {
    const action = this.#actions.get(id);
    if (action) this.app.run(action);
  }

  /** 按钮，点击时执行 `run`。 */
  protected button(id: string, text: string, run: Action, props: Partial<ButtonNode> = {}): ButtonNode {
    this.#actions.set(id, run);
    return { type: 'button', id, text, ...props };
  }

  /** 只显示图标的按钮，`text` 作为悬停提示。 */
  protected icon(id: string, icon: string, text: string, run: Action): ButtonNode {
    return this.button(id, text, run, { icon, compact: true, tooltip: text });
  }

  /** 可以点击的一行，`arrow` 是行首的箭头。 */
  protected line(
    id: string,
    spans: Span[],
    run: Action,
    { arrow, ...props }: Partial<BoxNode> & { arrow?: SvgNode } = {},
  ): BoxNode {
    this.#actions.set(id, run);
    const label = text(...spans);
    const content = arrow ? { direction: 'row' as const, gap: 4, children: [arrow, label] } : { children: [label] };
    return { type: 'box', id, click: true, ...content, ...props };
  }
}

export const row = (...children: PageNode[]): BoxNode => ({ type: 'box', direction: 'row', gap: 4, children });
export const column = (...children: PageNode[]): BoxNode => ({ type: 'box', gap: 0, children });
export const text = (...spans: Span[]): TextNode => ({ type: 'text', spans });
export const muted = (content: string): TextNode => ({ type: 'text', text: content, muted: true });
export const dim = (content: string) => ({ text: content, dim: true });
export const notice = (tone: TextNode['tone'], content: string): TextNode => ({ type: 'text', text: content, tone });

/** 展开或收起的箭头，大小和粗细与 Winc 的文件树相同，左侧留出 `level` 级缩进。 */
export function chevron(open: boolean, level: number): SvgNode {
  const left = level * 16;
  const path = open ? 'M4 8.5l3 3 3-3' : 'M5.5 7l3 3-3 3';
  const stroke = 'stroke="currentColor" stroke-opacity=".5" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"';
  const source = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-left} 0 ${left + 14} 20" fill="none" ${stroke}><path d="${path}"/></svg>`;
  return { type: 'svg', source, width: left + 14, height: 20 };
}

const LETTERS: Partial<Record<string, keyof typeof COLORS>> = {
  add: 'A', branch: 'A', import: 'A', edit: 'M', integrate: 'M', delete: 'D', purge: 'D', archive: 'D',
  'move/add': 'R', 'move/delete': 'D',
};
const COLORS = { A: 'ansi:green', M: 'ansi:blue', D: 'ansi:red', R: 'ansi:cyan' };

/** 改动种类的字母，与 Winc 的 Git 视图写法相同。M 比其他字母宽大约一个空格，补齐后各行的名称对齐。 */
export function letter(action: string) {
  const mark = LETTERS[action] ?? 'M';
  return { text: mark === 'M' ? 'M ' : `${mark}  `, fg: COLORS[mark] };
}

/** 截短超过 `max` 个字符的文字，不拆开占两个字符的符号。 */
export function clip(content: string, max: number): string {
  return content.length > max ? `${content.slice(0, max).replace(/[\ud800-\udbff]$/, '')}…` : content;
}
