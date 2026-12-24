// 插件页面的公共部分：合并重绘，并把控件的点击交给绘制时登记的操作。

export class View {
  app;
  #page;
  #tab = null;
  #scheduled = false;
  #actions = new Map();

  constructor(app, page) {
    this.app = app;
    this.#page = page;
  }

  get visible() {
    return this.#tab !== null;
  }

  opened(tab) {
    this.#tab = tab;
    this.invalidate();
  }

  closed() {
    this.#tab = null;
  }

  /** 稍后重绘一次，期间的多次调用合并。 */
  invalidate() {
    if (this.#scheduled || !this.visible) return;
    this.#scheduled = true;
    setTimeout(() => {
      this.#scheduled = false;
      if (!this.visible) return;
      this.#actions.clear();
      this.app.rpc.notify('winc/render', { page: this.#page, tab: this.#tab, nodes: this.render() });
    }, 15);
  }

  click(id) {
    const action = this.#actions.get(id);
    if (action) this.app.run(action);
  }

  /** 按钮，点击时执行 `run`。 */
  button(id, text, run, props = {}) {
    this.#actions.set(id, run);
    return { type: 'button', id, text, ...props };
  }

  /** 只显示图标的按钮，`text` 作为悬停提示。 */
  icon(id, icon, text, run) {
    return this.button(id, text, run, { icon, compact: true, tooltip: text });
  }

  /** 可以点击的一行。等宽的文字较小，行高也较小。 */
  line(id, spans, run, props = {}) {
    this.#actions.set(id, run);
    return { type: 'box', id, click: true, children: [{ type: 'text', mono: true, spans }], ...props };
  }
}

export const row = (...children) => ({ type: 'box', direction: 'row', gap: 4, children });
export const column = (...children) => ({ type: 'box', gap: 0, children });
export const text = (...spans) => ({ type: 'text', spans });
export const muted = (content) => ({ type: 'text', text: content, muted: true });
export const dim = (content) => ({ text: content, dim: true });
export const bold = (content) => ({ text: content, bold: true });
export const notice = (tone, content) => ({ type: 'text', text: content, tone });

const LETTERS = {
  add: 'A', branch: 'A', import: 'A', edit: 'M', integrate: 'M', delete: 'D', purge: 'D', archive: 'D',
  'move/add': 'R', 'move/delete': 'D',
};
const COLORS = { A: 'ansi:green', M: 'ansi:blue', D: 'ansi:red', R: 'ansi:cyan' };

/** 改动种类的字母，与 Winc 的 Git 视图写法相同。 */
export function letter(action) {
  const mark = LETTERS[action] ?? 'M';
  return { text: `${mark} `, fg: COLORS[mark], bold: true };
}

/** 截短超过 `max` 个字符的文字，不拆开占两个字符的符号。 */
export function clip(content, max) {
  return content.length > max ? `${content.slice(0, max).replace(/[\ud800-\udbff]$/, '')}…` : content;
}
