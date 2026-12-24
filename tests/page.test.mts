// 侧栏内容的测试，不需要 p4d：文件很多时的取舍，以及没有 `tree` 节点时画出的行。

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';

import type { App } from '../plugins/perforce/lib/app.mts';
import { ChangesPage } from '../plugins/perforce/lib/changes-page.mts';
import { setLocale } from '../plugins/perforce/lib/i18n.mts';
import { Place } from '../plugins/perforce/lib/place.mts';
import type { PageNode, TreeItem } from '../plugins/perforce/lib/protocol.mts';
import { Rows } from '../plugins/perforce/lib/rows.mts';
import { flatten, textOf } from './support/winc.mts';

/** 待提交的变更列表中有工作区的文件 `changes` 时，侧栏上的树形列表。 */
async function listed(...changes: string[][]): Promise<TreeItem[]> {
  const pending = changes.map((names, index) => {
    const files = names.map((name) => ({ depot: `//depot/${name}`, path: `/ws/${name}`, action: 'edit' }));
    return { id: `${index}`, description: 'x'.repeat(5000), shelved: false, files };
  });
  const sent: PageNode[][] = [];
  const app = {
    session: { ready: true, info: { clientName: 'ws' } },
    place: new Place({ path: '/ws' }),
    changes: { pending },
    rpc: { notify: (_method: string, { nodes }: { nodes: PageNode[] }) => sent.push(nodes) },
  };
  const page = new ChangesPage(app as unknown as App, 'changes');
  page.opened(1);
  while (!sent.length) await wait(5);
  // `flatten` 按 Winc 的上限检查内容。
  return flatten(sent[0]).flatMap((node) => (node.type === 'tree' ? node.items : []));
}

test('files that do not fit on a page are counted instead', async () => {
  setLocale('zh-CN');
  for (const folder of ['', '很长的目录/'.repeat(40)]) {
    const many = Array.from({ length: 20_000 }, (_, i) => `${folder}${i}.c`);
    const [first, second, small] = await listed(many, many.map((name) => `other/${name}`), ['a.c', 'b.c']);
    for (const { count, items = [] } of [first, second]) {
      assert.equal(count, 20_000);
      assert.ok(items.length > 400);
      assert.equal(items.at(-1)?.text, `还有 ${20_000 - (items.length - 1)} 个文件没有列出。`);
    }
    // 之后的列表仍然完整。
    assert.deepEqual(small.items?.map(({ text }) => text), ['a.c', 'b.c']);
  }
});

test('without tree nodes the same list is drawn as rows', () => {
  const events: string[] = [];
  const rows = new Rows({
    click: (id) => events.push(`click ${id}`),
    toggle: (id, open) => events.push(`${open ? 'expand' : 'collapse'} ${id}`),
    invalidate: () => {},
  });
  const file: TreeItem = { id: 'a', text: 'a.c', detail: 'first-long-folder/second-long-folder/third', file: 'a.c', mark: 'added' };
  const shelf: TreeItem = { id: 'shelf', text: 'Shelf', items: [{ id: 'none', text: 'Loading', mark: 'ignored' }] };
  const change: TreeItem = { id: 'change', text: '#1', detail: 'About', count: 1, expanded: true, items: [file, shelf] };
  const draw = (...items: TreeItem[]) => {
    const nodes = flatten(rows.draw([{ type: 'box', children: [{ type: 'tree', id: 'tree', items }] }]));
    return nodes.map(textOf).filter(Boolean);
  };

  const collapsed = ['#1  About  1', '     A  a.c  …/third', 'Shelf'];
  assert.deepEqual(draw(change), collapsed);
  assert.ok(rows.click('toggle:shelf') && rows.click('file:change:0') && !rows.click('refresh'));
  assert.deepEqual(events, ['expand shelf', 'click a']);
  assert.deepEqual(draw(change), [...collapsed, 'Loading']);

  // 收起的项之下仍记得各项的状态，不在内容中的项则不再记得。
  rows.click('toggle:change');
  assert.deepEqual(draw(change), ['#1  About  1']);
  rows.click('toggle:change');
  assert.deepEqual(draw(change), [...collapsed, 'Loading']);
  draw();
  assert.deepEqual(draw(change), collapsed);
});
