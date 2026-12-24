// 没有 `tree` 节点的 Winc 上的代替画法：把树形列表画成可以点击的行，并像 Winc 一样保留展开和选中的
// 状态、发出事件。

import { t } from './i18n.mts';
import type { BoxNode, FileMark, PageNode, SvgNode, TreeItem } from './protocol.mts';
import { type View, dim, muted, text } from './view.mts';
import { clipStart, clipWidth, width } from './width.mts';

/** 每个列表起初显示的文件数，以及每次增加的数量。 */
const FILES = 100;
/** 整页至多显示的文件数，每个占两个节点，一页的上限为 4096 个。 */
const MAX_FILES = 1500;
/** 默认宽度的侧栏中一行大约容纳的宽度，以字号为单位。更长的内容截短，每一项因此只占一行。 */
const LINE = 18.5;
/** 标题行的箭头和它与文字的间距所占的宽度。 */
const ARROW = 1.4;
/** 每一级缩进的空格数，与文件树的缩进大致同宽。 */
const INDENT = 5;

/** 文件状态的字母，与 Winc 的 Git 视图写法相同。M 比其他字母宽大约一个空格，补齐后各行的名称对齐。 */
const LETTERS: Record<FileMark, { text: string; fg?: string }> = {
  added: { text: 'A  ', fg: 'ansi:green' },
  modified: { text: 'M ', fg: 'ansi:blue' },
  deleted: { text: 'D  ', fg: 'ansi:red' },
  renamed: { text: 'R  ', fg: 'ansi:cyan' },
  ignored: { text: '' },
};

/** 接收事件的页面。 */
type Listener = Pick<View, 'click' | 'toggle' | 'invalidate'>;

/** 可以展开的一项的状态。 */
interface Branch {
  open: boolean;
  /** 显示的文件数。 */
  files: number;
}

export class Rows {
  #page: Listener;
  #branches = new Map<string, Branch>();
  /** 最近点击的文件。 */
  #selected: string | null = null;
  /** 各行点击时执行的操作。 */
  #clicks = new Map<string, () => void>();
  /** 本次绘制还可以显示的文件数。 */
  #room = 0;

  constructor(page: Listener) {
    this.#page = page;
  }

  /** 把 `nodes` 中的树形列表换成行，其他节点不变。 */
  draw(nodes: PageNode[]): PageNode[] {
    const before = this.#branches;
    this.#branches = new Map();
    this.#clicks.clear();
    this.#room = MAX_FILES;
    const replace = (node: PageNode): PageNode[] => {
      if (node.type === 'box') return [{ ...node, children: node.children.flatMap(replace) }];
      if (node.type !== 'tree') return [node];
      const { id, items } = node;
      // 列表自身是最外一级，始终展开。
      this.#restore([{ id, text: '', items, expandable: true, expanded: true }], before);
      return this.#list(id, items, 0);
    };
    return nodes.flatMap(replace);
  }

  /** 点击了控件 `id`，它不是这里画出的行时返回 `false`。 */
  click(id: string): boolean {
    const click = this.#clicks.get(id);
    if (!click) return false;
    click();
    this.#page.invalidate();
    return true;
  }

  /**
   * 沿用上次绘制时的状态 `before`，不再记录已经不在内容中的项。这个插件给出的 `expanded` 不会变，因此只在
   * 一项第一次出现时采用。
   */
  #restore(items: TreeItem[], before: Map<string, Branch>): void {
    for (const { id, items: children = [], expanded = false } of items.filter(isBranch)) {
      this.#branches.set(id, before.get(id) ?? { open: expanded, files: FILES });
      this.#restore(children, before);
    }
  }

  #stateOf(id: string): Branch {
    return this.#branches.get(id) ?? { open: false, files: FILES };
  }

  /** `parent` 之下的各项，先是文件，然后是其他项。 */
  #list(parent: string, items: TreeItem[], level: number): PageNode[] {
    const branch = this.#stateOf(parent);
    const files = items.filter(({ file }) => file !== undefined);
    const shown = Math.min(files.length, branch.files, this.#room);
    this.#room -= shown;
    // 最外一级的文件也缩进，与标题的文字对齐。
    const rows: PageNode[] = files
      .slice(0, shown)
      .map((file, index) => this.#file(`file:${parent}:${index}`, file, Math.max(level, 1)));
    const count = files.length - shown;
    if (count > 0) {
      const id = this.#on(`files:${parent}`, () => (branch.files = shown + FILES));
      rows.push({ type: 'button', id, text: t('files.more', { count }), disabled: this.#room === 0 });
    }
    for (const item of items) {
      if (isBranch(item)) rows.push(...this.#branch(item, level));
      else if (item.file === undefined) rows.push(muted(item.text));
    }
    return rows;
  }

  /** 点击后展开或收起的标题行，以及展开时它之下的各项。 */
  #branch({ id, text: title, detail = '', count, items = [] }: TreeItem, level: number): PageNode[] {
    const branch = this.#stateOf(id);
    const { open } = branch;
    const flip = () => {
      branch.open = !open;
      this.#page.toggle(id, !open);
    };
    const total = count === undefined ? '' : `  ${count}`;
    const about = clipWidth(detail, LINE - ARROW - width(`${indent(level)}${title}  ${total}`));
    const label = text(title, ...(detail ? [dim(`  ${about}`)] : []), dim(total));
    const row: BoxNode = {
      type: 'box',
      id: this.#on(`toggle:${id}`, flip),
      click: true,
      direction: 'row',
      gap: 4,
      children: [chevron(open, level), label],
    };
    return open ? [row, ...this.#list(id, items, level + 1)] : [row];
  }

  /** 标识为 `row` 的文件行，点击后选中。 */
  #file(row: string, { id, text: name, detail = '', mark = 'ignored' }: TreeItem, level: number): BoxNode {
    const letter = LETTERS[mark];
    // 目录只留下最后几级，它们最能区分同名的文件。
    const folder = clipStart(detail, LINE - width(`${indent(level)}${letter.text}${name}  `));
    const label = text(indent(level), letter, name, ...(folder ? [dim(`  ${folder}`)] : []));
    const open = () => {
      this.#selected = id;
      this.#page.click(id);
    };
    return { type: 'box', id: this.#on(row, open), click: true, selected: this.#selected === id, children: [label] };
  }

  /** 登记点击行 `id` 时执行的操作，返回它的标识。 */
  #on(id: string, click: () => void): string {
    this.#clicks.set(id, click);
    return id;
  }
}

const isBranch = ({ items, expandable }: TreeItem) => expandable || Boolean(items?.length);

const indent = (level: number) => ' '.repeat(level * INDENT);

/** 展开或收起的箭头，大小和粗细与 Winc 的文件树相同，左侧留出 `level` 级缩进。 */
function chevron(open: boolean, level: number): SvgNode {
  const left = level * 16;
  const path = open ? 'M4 8.5l3 3 3-3' : 'M5.5 7l3 3-3 3';
  const stroke = 'stroke="currentColor" stroke-opacity=".5" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"';
  const source = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-left} 0 ${left + 14} 20" fill="none" ${stroke}><path d="${path}"/></svg>`;
  return { type: 'svg', source, width: left + 14, height: 20 };
}
