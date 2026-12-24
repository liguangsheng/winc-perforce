// 插件页面的公共部分：合并重绘，并把用户的操作交给绘制时登记的处理方法。

import type { App } from './app.mts';
import type { BoxNode, ButtonNode, PageNode, Span, TextNode, TreeItem, TreeNode } from './protocol.mts';
import type { Rows } from './rows.mts';

/** 点击控件时执行的操作。 */
type Action = () => unknown;
/** 用户展开或收起树形列表中的一项之后执行的操作。 */
type Toggle = (open: boolean) => unknown;

/** 树形列表中的一项和它的操作。 */
export interface Item extends Omit<TreeItem, 'items'> {
  items?: Item[];
  click?: Action;
  toggle?: Toggle;
}

export abstract class View {
  /** Winc 没有 `tree` 节点时的代替画法。 */
  rows: Rows | null = null;

  protected readonly app: App;
  #page: string;
  #tab: number | null = null;
  #scheduled = false;
  #actions = new Map<string, Action>();
  #toggles = new Map<string, Toggle>();
  /** 选中的项所在的树形列表。 */
  #selected: string | null = null;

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
      this.#toggles.clear();
      const nodes = this.render();
      this.app.rpc.notify('winc/render', { page: this.#page, tab: this.#tab, nodes: this.rows?.draw(nodes) ?? nodes });
    }, 15);
  }

  /** 用户点击了控件或树形列表中的项 `id`。 */
  click(id: string): void {
    if (this.rows?.click(id)) return;
    const action = this.#actions.get(id);
    if (action) this.app.run(action);
  }

  /** 用户展开或收起了树形列表中的项 `id`。 */
  toggle(id: string, open: boolean): void {
    const toggle = this.#toggles.get(id);
    if (toggle) this.app.run(() => toggle(open));
  }

  /** 用户在树形列表 `tree` 中选中了另一项。 */
  select(tree: string): void {
    if (this.#selected === tree) return;
    this.#selected = tree;
    this.invalidate();
  }

  /** 树形列表，各项的标识在整个页面中唯一。 */
  protected tree(id: string, items: Item[]): TreeNode {
    const register = ({ click, toggle, items: children, ...item }: Item): TreeItem => {
      if (click) this.#actions.set(item.id, click);
      if (toggle) this.#toggles.set(item.id, toggle);
      return { ...item, items: children?.map(register) };
    };
    // Winc 为每个列表各保留一个选中的项，用户选中另一个列表中的项之后，取消这个列表中的。
    const selected = this.#selected === null || this.#selected === id ? undefined : null;
    return { type: 'tree', id, selected, items: items.map(register) };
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

  /** 可以点击的一行文字。 */
  protected line(id: string, spans: Span[], run: Action): BoxNode {
    this.#actions.set(id, run);
    return { type: 'box', id, click: true, children: [text(...spans)] };
  }
}

export const row = (...children: PageNode[]): BoxNode => ({ type: 'box', direction: 'row', gap: 4, children });
export const column = (...children: PageNode[]): BoxNode => ({ type: 'box', gap: 0, children });
export const text = (...spans: Span[]): TextNode => ({ type: 'text', spans });
export const muted = (content: string): TextNode => ({ type: 'text', text: content, muted: true });
export const dim = (content: string) => ({ text: content, dim: true });
export const notice = (tone: TextNode['tone'], content: string): TextNode => ({ type: 'text', text: content, tone });

/** 截短超过 `max` 个字符的文字，不拆开占两个字符的符号。 */
export function clip(content: string, max: number): string {
  return content.length > max ? `${content.slice(0, max).replace(/[\ud800-\udbff]$/, '')}…` : content;
}
