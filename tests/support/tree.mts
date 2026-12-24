// 测试用的树形列表，保留展开和选中状态的规则与 Winc 的 `tree` 节点相同。

import assert from 'node:assert/strict';

import type { TreeItem, TreeNode } from '../../plugins/perforce/lib/protocol.mts';

const LETTERS = { added: 'A  ', modified: 'M ', deleted: 'D  ', renamed: 'R  ', ignored: '' };

/** 显示出来的一行，文字的写法与没有 `tree` 节点时画出的行相同。 */
interface Row {
  item: TreeItem;
  text: string;
}

export class Tree {
  /** 选中的项的标识。 */
  selected: string | null = null;

  #node: TreeNode = { type: 'tree', id: '', items: [] };
  #folds = new Map<string, { given?: boolean; open: boolean }>();

  /** 换成插件给出的 `node`。其中的取值与上次给出的不同时才采用，否则保留用户的选择。 */
  update(node: TreeNode): void {
    const items = allItems(node);
    const folds = this.#folds;
    this.#folds = new Map();
    for (const { id, expanded: given } of items.filter(isExpandable)) {
      const old = folds.get(id);
      const kept = old && (given === undefined || given === old.given);
      this.#folds.set(id, { given, open: kept ? old.open : given === true });
    }
    if (node.selected !== undefined && node.selected !== this.#node.selected) this.selected = node.selected;
    if (!items.some(({ id }) => id === this.selected)) this.selected = null;
    this.#node = node;
  }

  get rows(): Row[] {
    const visit = (items: TreeItem[], level: number): Row[] =>
      items.flatMap((item) => {
        const { id, text, detail, count, mark = 'ignored', items: children = [] } = item;
        const line = [`${' '.repeat(level * 5)}${LETTERS[mark]}${text}`, detail, count].filter((part) => part || part === 0);
        return [{ item, text: line.join('  ') }, ...(this.#folds.get(id)?.open ? visit(children, level + 1) : [])];
      });
    return visit(this.#node.items, 0);
  }

  /** 展开或收起一项，返回之后是否展开，它不能展开时返回 `null`。 */
  toggle({ id }: TreeItem): boolean | null {
    const fold = this.#folds.get(id);
    if (!fold) return null;
    fold.open = !fold.open;
    return fold.open;
  }
}

/** 按 Winc 的规则检查列表：标识唯一且不超过 1024 个字符，文字不过长，至多 32 层。返回项数和字符总数。 */
export function checkTree(node: TreeNode): { items: number; characters: number } {
  const items = allItems(node);
  assert.equal(new Set(items.map(({ id }) => id)).size, items.length, 'Duplicate items');
  let characters = 0;
  for (const { id, text, detail = '', tooltip = '' } of items) {
    assert.ok(id && id.length <= 1024 && text.length <= 2000 && detail.length <= 2000 && tooltip.length <= 500, `Invalid item ${id}`);
    characters += text.length + detail.length + tooltip.length;
  }
  const depth = (children: TreeItem[]): number => 1 + Math.max(0, ...children.map((item) => (item.items ? depth(item.items) : 0)));
  assert.ok(depth(node.items) <= 32, 'The tree is too deep');
  return { items: items.length, characters };
}

function allItems({ items }: TreeNode): TreeItem[] {
  const visit = (item: TreeItem): TreeItem[] => [item, ...(item.items ?? []).flatMap(visit)];
  return items.flatMap(visit);
}

const isExpandable = ({ expandable, items }: TreeItem) => expandable || Boolean(items?.length);
