// 用真实的 p4d 运行插件。环境变量 P4D 可以指定 p4d 的路径，找不到时跳过。

import assert from 'node:assert/strict';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';

import { Server, available } from './support/server.mts';
import { Winc } from './support/winc.mts';

const EOL = process.platform === 'win32' ? '\r\n' : '\n';
const lines = (...items: string[]) => items.map((item) => item + EOL).join('');
const FIND = '按编号查看变更列表';
const options = { skip: !available && 'p4d is not available', timeout: 120_000 };

const MODES = [
  { name: 'local folder, non-Unicode server', remote: false, unicode: false, tree: true },
  { name: 'local folder, Unicode server, Winc without tree nodes', remote: false, unicode: true, tree: false },
  { name: 'SSH folder, Unicode server', remote: true, unicode: true, tree: true },
];

for (const mode of MODES) {
  describe(mode.name, options, () => {
    const server = new Server(mode);
    const submitted = { first: '', second: '', third: '' };
    const beforeEdit = lines('top', 'removed', 'middle', 'bottom');
    const afterEdit = lines('added', '', 'top', 'middle') + 'bottom';
    let winc: Winc | undefined;

    const start = ({ folder = server.at('proj'), client }: { folder?: string; client?: string } = {}) => {
      winc = new Winc({ folder, env: server.env(client), remote: mode.remote, tree: mode.tree });
      return winc;
    };

    before(async () => {
      await server.start();
      for (const name of ['说明.txt', 'gone.txt', 'old.txt', 'shelf.txt']) server.write(`proj/${name}`, lines('one', 'two'));
      server.write('proj/logo.bin', Buffer.from([0, 1, 2, 255]));
      server.write('elsewhere/b.txt', lines('b'));
      server.open(['add'], 'proj/说明.txt', 'proj/gone.txt', 'proj/old.txt', 'proj/shelf.txt', 'proj/logo.bin', 'elsewhere/b.txt');
      submitted.first = server.submit('第一版');
      server.open(['edit'], 'proj/说明.txt', 'proj/old.txt', 'proj/logo.bin');
      server.write('proj/说明.txt', lines('one', '二 ©'));
      server.open(['move'], 'proj/old.txt', 'proj/new.txt');
      server.write('proj/new.txt', lines('one', 'renamed'));
      server.open(['delete'], 'proj/gone.txt');
      submitted.second = server.submit('第二版\n更多说明');

      server.write('proj/lines.txt', beforeEdit);
      server.open(['add'], 'proj/lines.txt');
      server.submit('初始内容');
      server.open(['edit'], 'proj/lines.txt');
      server.write('proj/lines.txt', afterEdit);
      submitted.third = server.submit('增删行');

      mkdirSync(join(server.root, 'other'));
      server.p4(['client', '-i'], `Client: other_ws\nOwner: alice\nRoot: ${join(server.root, 'other')}\nView:\n\t//depot/... //other_ws/...\n`);
      server.p4(['-c', 'other_ws', 'change', '-i'], 'Change: new\nClient: other_ws\nDescription: 另一个工作区的改动\n');
    });

    afterEach(() => winc?.stop());
    after(() => server.stop());

    test('checked out files are compared with the synced revision', async () => {
      server.open(['edit'], 'proj/shelf.txt', 'elsewhere/b.txt');
      server.write('proj/shelf.txt', lines('one', 'shelved', 'two'));
      const change = server.change('搁置测试');
      server.p4(['shelve', '-c', change]);
      server.open(['edit'], 'proj/说明.txt');
      server.write('proj/新 #1.txt', lines('x'));
      server.open(['add', '-f'], 'proj/新 #1.txt');

      const page = start();
      await page.shows('搁置测试');
      assert.match(page.text, /默认 {2}2/);
      assert.doesNotMatch(page.text, /第一版|第二版/);
      const live = await page.diff('说明.txt');
      assert.deepEqual(live.left, { title: '#2 说明.txt', text: lines('one', '二 ©') });
      assert.deepEqual(live.right, { title: '说明.txt', ...page.location(server.at('proj/说明.txt')) });
      const added = await page.diff('新 #1.txt');
      assert.deepEqual(added.left, { title: '（新文件）', text: '' });
      assert.deepEqual(added.right, { title: '新 #1.txt', ...page.location(server.at('proj/新 #1.txt')) });
      // 标题相同时 Winc 只使用一个标签。
      assert.equal(added.title, live.title);
      // 工作区中打开的目录以外的文件同样列出。
      assert.deepEqual((await page.diff('b.txt')).right, { title: 'b.txt', ...page.location(server.at('elsewhere/b.txt')) });

      // 搁置的文件在变更列表之下缩进，目录同样相对于打开的目录，在它以外的写出服务器上的路径。
      await page.click('搁置的文件');
      await page.shows(`搁置的文件  2\n${' '.repeat(10)}M b.txt  `);
      assert.match(page.text, /^ {10}M b\.txt {2}\S*\/elsewhere\n {10}M shelf\.txt$/m);
      const shelved = await page.diff('shelf.txt', 1);
      assert.deepEqual(shelved.left, { title: '#1 shelf.txt', text: lines('one', 'two') });
      assert.deepEqual(shelved.right, { title: `@=${change} shelf.txt`, text: lines('one', 'shelved', 'two') });
    });

    test('what the user collapsed stays collapsed', async () => {
      const page = start();
      await page.shows('新 #1.txt');
      await page.click('默认');
      await page.until(() => !page.text.includes('新 #1.txt'), 'collapsed');
      const { updates } = page;
      await page.click('刷新');
      await page.until(() => page.updates > updates, 'refreshed');
      assert.doesNotMatch(page.text, /新 #1\.txt/);
      assert.match(page.text, /shelf\.txt/);
      await page.click('默认');
      await page.shows('新 #1.txt');
    });

    test('shelved files that cannot be read say why and can be retried', async () => {
      const [change] = /\d+/.exec(server.p4(['change', '-i'], 'Change: new\nDescription: 即将删除\n')) ?? [''];
      server.write('proj/dropped.txt', lines('x'));
      server.open(['add', '-c', change], 'proj/dropped.txt');
      server.p4(['shelve', '-c', change]);
      server.open(['revert'], 'proj/dropped.txt');
      const page = start();
      await page.shows(`#${change}  即将删除  0`);
      server.p4(['shelve', '-d', '-c', change]);
      server.p4(['change', '-d', change]);
      const reason = `${change} - no such changelist.`;
      await page.click('搁置的文件');
      await page.shows(reason);
      await page.click('搁置的文件');
      await page.until(() => !page.text.includes(reason), 'collapsed');
      await page.click('搁置的文件');
      await page.until(() => page.notices.length === 2 && page.text.includes(reason), 'second attempt');
      assert.deepEqual(page.notices, [reason, reason]);
    });

    test('the workspace can be switched', async () => {
      const page = start();
      await page.shows('alice_ws');
      page.picked = 'other_ws';
      await page.click('alice_ws');
      await page.shows('另一个工作区的改动');
      assert.deepEqual(page.listed, ['alice_ws', 'other_ws']);
      assert.doesNotMatch(page.text, /搁置测试/);
      // 刷新后仍是选择的工作区，打开别的目录后重新确定。
      await page.click('刷新');
      await page.shows('other_ws');
      page.send('winc/workspaceChanged', page.location(server.at('elsewhere')));
      await page.shows('alice_ws');

      // 目录不在任何工作区中时也可以选择。
      page.send('winc/workspaceChanged', page.location(server.root));
      await page.shows('不在你的任何 Perforce 工作区中');
      await page.click('切换工作区');
      await page.shows('另一个工作区的改动');
    });

    test('any changelist can be opened by its number', async () => {
      const page = start();
      await page.shows('alice_ws');
      page.typed = '99999';
      await page.click(FIND);
      await page.until(() => page.notices.some((notice) => /no such changelist/.test(notice)), 'unknown number');
      page.typed = ` #${submitted.second} `;
      await page.click(FIND);
      await page.shows('更多说明');

      const deleted = await page.diff('gone.txt');
      assert.deepEqual(deleted.left, { title: '#1 gone.txt', text: lines('one', 'two') });
      assert.deepEqual(deleted.right, { title: '（已删除）', text: '' });
      // 整个侧栏只有一处选中。
      await page.until(() => page.selected.join() === 'D  gone.txt', 'selected file');
      await page.diff('shelf.txt');
      await page.until(() => page.selected.join() === 'M shelf.txt', 'another selected file');
      // 重命名的文件与原来的文件比较。
      const renamed = await page.diff('new.txt');
      assert.deepEqual(renamed.left, { title: '#1 old.txt', text: lines('one', 'two') });
      assert.deepEqual(renamed.right, { title: '#1 new.txt', text: lines('one', 'renamed') });
      await page.click('logo.bin');
      await page.until(() => page.notices.some((notice) => notice.includes('不是文本文件')), 'binary notice');
      // 再次点击标题关闭。
      await page.click(`#${submitted.second}`);
      await page.until(() => !page.text.includes('更多说明'), 'closed');
    });

    test('submitted revisions reach Winc without padding or an extra final newline', async () => {
      const page = start();
      await page.shows('alice_ws');
      page.typed = submitted.third;
      await page.click(FIND);
      const { left, right } = await page.diff('lines.txt');
      assert.deepEqual(left, { title: '#1 lines.txt', text: beforeEdit });
      assert.deepEqual(right, { title: '#2 lines.txt', text: afterEdit });
    });

    test('the workspace is found by its root when none is configured', async () => {
      const page = start({ client: 'nonexistent_ws' });
      await page.shows('alice_ws');
      page.send('winc/workspaceChanged', page.location(server.root));
      await page.shows('不在你的任何 Perforce 工作区中');
    });

    test('a page never holds more than Winc accepts', async () => {
      mkdirSync(server.at('many'));
      const names = Array.from({ length: 1700 }, (_, i) => `many/${i}.txt`);
      for (const name of names) server.write(name, 'x');
      for (let i = 0; i < names.length; i += 100) server.open(['add'], ...names.slice(i, i + 100));
      const page = start();
      await page.shows('../many');
      if (!mode.tree) {
        // 可以点击的行每个占两个节点，每次增加 100 个文件，至多 1500 个。
        for (let shown = 100; shown < 1500; shown += 100) {
          const label = /显示其余 \d+ 个文件/;
          const [button] = await page.until(() => label.exec(page.text), 'more files');
          await page.click(button);
          await page.until(() => !page.text.includes(button), 'longer list');
        }
      }
      assert.equal(page.text.match(/ \.\.\/many$/gm)?.length, mode.tree ? names.length : 1500);
      for (let i = 0; i < names.length; i += 100) server.open(['revert'], ...names.slice(i, i + 100));
      rmSync(server.at('many'), { recursive: true });
    });

    test('a lost connection is explained and recovers', async () => {
      if (!mode.remote) {
        winc = new Winc({ folder: server.at('proj'), env: { ...server.env(), P4PORT: 'localhost:1' }, locale: 'en-US' });
        await winc.shows('Cannot connect to Perforce.');
        assert.match(winc.text, /TCP connect to localhost:1 failed/);
        return;
      }
      const page = start();
      await page.shows('alice_ws');
      page.online = false;
      await page.click('刷新');
      await page.shows('无法连接 Perforce');
      page.online = true;
      page.send('winc/connectionChanged', { host: 'box', state: 'connected' });
      await page.shows('alice_ws');
    });
  });
}

describe('login', options, () => {
  const server = new Server();
  let winc: Winc | undefined;

  before(async () => {
    await server.start();
    server.p4(['passwd'], 'Secret123!\nSecret123!\n');
  });

  after(async () => {
    await winc?.stop();
    await server.stop();
  });

  test('asks for the password and connects', async () => {
    const page = new Winc({ folder: server.at('.'), env: server.env() });
    winc = page;
    await page.shows('alice 需要登录');
    page.typed = 'wrong';
    await page.click('登录');
    await page.until(() => page.notices.some((notice) => /Password invalid/.test(notice)), 'rejected password');
    page.typed = 'Secret123!';
    await page.click('登录');
    await page.shows('没有待提交的变更列表');
    assert.doesNotMatch(page.log, /Secret123|wrong/);
  });
});
