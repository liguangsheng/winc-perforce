import assert from 'node:assert/strict';
import { test } from 'node:test';

import { alignTexts } from '../plugins/perforce/lib/align.mts';
import { compare, shiftChanges } from '../plugins/perforce/lib/compare.mts';
import { Codec, legacyEncoding } from '../plugins/perforce/lib/encoding.mts';
import { parseMarshal } from '../plugins/perforce/lib/marshal.mts';
import { Place, unescapeSpec } from '../plugins/perforce/lib/place.mts';
import type { Requests } from '../plugins/perforce/lib/protocol.mts';
import type { Rpc } from '../plugins/perforce/lib/rpc.mts';
import { Session } from '../plugins/perforce/lib/session.mts';

test('legacy text round-trips and UTF-8 is still recognised', () => {
  const codec = new Codec('gbk');
  for (const text of ['说明.md', '说', '诚実', 'plain', '混合 mixed 文本']) {
    assert.equal(codec.decode(codec.encode(text)), text);
  }
  assert.equal(codec.decode(Buffer.from('说明 UTF-8')), '说明 UTF-8');
  assert.equal(new Codec().decode(Buffer.from('é中')), 'é中');
  assert.equal(new Codec('windows-1252').decode(Buffer.from([0x63, 0xe9])), 'cé');
});

test('file contents that are valid UTF-8 are never taken for a legacy encoding', () => {
  const codec = new Codec('gbk');
  assert.equal(codec.decodeContent(Buffer.from('© 2026 café')), '© 2026 café');
  assert.equal(codec.decodeContent(codec.encode('说明')), '说明');
});

test('the legacy encoding follows the system region', () => {
  assert.equal(legacyEncoding('auto', 'zh-CN'), 'gbk');
  assert.equal(legacyEncoding('auto', 'zh-Hant-HK'), 'big5');
  assert.equal(legacyEncoding('auto', 'en-US'), 'windows-1252');
  assert.equal(legacyEncoding('shift_jis', 'zh-CN'), 'shift_jis');
  assert.equal(legacyEncoding('utf-8', 'zh-CN'), null);
});

test('marshalled dictionaries keep byte lengths', () => {
  const string = (text: string) => {
    const bytes = Buffer.from(text);
    const head = Buffer.alloc(5, 's');
    head.writeInt32LE(bytes.length, 1);
    return Buffer.concat([head, bytes]);
  };
  const level = Buffer.from([0x69, 2, 0, 0, 0]);
  const record = Buffer.concat([Buffer.from('{'), string('data'), string('中0{'), string('level'), level, Buffer.from('0')]);
  const read = (buffer: Buffer) => parseMarshal(buffer, (bytes) => bytes.toString());
  assert.deepEqual(read(Buffer.concat([record, record])), [{ data: '中0{', level: 2 }, { data: '中0{', level: 2 }]);
  assert.throws(() => read(Buffer.from('Enter password: ')), SyntaxError);
});

test('places translate between p4 and Winc paths', () => {
  const local = new Place({ path: 'C:\\Work\\Game\\', remote: null });
  assert.deepEqual(local.location('C:\\Work\\Game\\a.c'), { path: 'C:\\Work\\Game\\a.c' });
  assert.ok(local.isUnder('c:\\work') && local.isUnder('C:\\') && !local.isUnder('C:\\Work\\Gam'));
  assert.equal(local.relative('c:\\work\\game\\Src\\a.c'), 'Src\\a.c');
  assert.equal(local.relative('C:\\Work\\Tools\\a.c'), '..\\Tools\\a.c');
  assert.equal(local.relative('D:\\a.c'), 'D:\\a.c');

  const linux = new Place({ path: null, remote: { host: 'box', path: '/home/me/ws #1' } });
  assert.deepEqual(linux.location('/home/me/a'), { remote: { host: 'box', path: '/home/me/a' } });
  assert.equal(linux.everything, '/home/me/ws %231/...');
  assert.ok(linux.isUnder('/home/me') && !linux.isUnder('/home/ME'));

  const windows = new Place({ path: null, remote: { host: 'pc', path: '/D:/ws' } });
  assert.equal(windows.root, 'D:\\ws');
  assert.deepEqual(windows.location('D:\\ws\\a b.c'), { remote: { host: 'pc', path: '/D:/ws/a b.c' } });
  assert.equal(unescapeSpec('a %231 %40x 100%25%2A.txt'), 'a #1 @x 100%*.txt');
});

test('depot paths are shown relative to the open folder', async () => {
  const answers: Record<string, object[]> = {
    info: [{ userName: 'me', clientName: 'ws', clientRoot: 'D:\\ws' }],
    where: [
      { depotFile: '//depot/main/Game/...', path: 'D:\\ws\\Game\\...' },
      { unmap: '', depotFile: '//depot/main/Game/Tools/...', path: 'D:\\ws\\Game\\Tools\\...' },
      { depotFile: '//depot/tools%402/...', path: 'D:\\ws\\Game\\Tools\\...' },
    ],
  };
  const request = async (_method: string, { argv }: Requests['winc/run']['params']) => {
    const command = argv.find((each) => each in answers) ?? '';
    const stdout = answers[command].map((record) => JSON.stringify(record)).join('\n');
    return { code: 0, stdout, stderr: '', stdoutTruncated: false, timedOut: false };
  };
  const session = new Session({ request } as unknown as Rpc, () => {}, () => {});
  session.open(new Place({ path: null, remote: { host: 'pc', path: '/D:/ws/Game' } }), {});
  await session.connect();
  assert.equal(session.status, 'ready');
  assert.equal(session.relative('//depot/main/Game/Src/a.c'), 'Src\\a.c');
  // Windows 上打开目录时的大小写可能与服务器上的不同。
  assert.equal(session.relative('//depot/Main/game/Src/a.c'), 'Src\\a.c');
  assert.equal(session.relative('//depot/tools@2/pack.py'), 'Tools\\pack.py');
  assert.equal(session.relative('//depot/main/Gameplay/a.c'), '//depot/main/Gameplay/a.c');
});

const rows = (a: string, b: string) => alignTexts(a, b).map((text) => text.split('\n').slice(0, -1));

test('unchanged lines get the same number on both sides', () => {
  // 补的行在两侧不同，也不是空行，Winc 才不会把它们和别的行对应起来。
  assert.deepEqual(rows('a\nb\n', 'a\n\nx\nb\n'), [['a', ' ', ' ', 'b'], ['a', '', 'x', 'b']]);
  assert.deepEqual(rows('a\nx\ny\nb', 'a\nz\nb'), [['a', 'x', 'y', 'b'], ['a', 'z', '  ', 'b']]);
  assert.deepEqual(rows('\ufeffa\r\nb\r\n', 'a\nb\n'), [['a', 'b'], ['a', 'b']]);
});

test('the padding follows changes that Winc moves next to each other', () => {
  // 增加的函数连同空行上移一行，与前面的改动并在一起。
  const [left, right] = rows('limit = 8\n\nstep()\n', 'limit = 12\n\nleave() {\n}\n\nstep()\n');
  assert.deepEqual(left, ['limit = 8', ' ', ' ', ' ', '', 'step()']);
  assert.deepEqual(right, ['limit = 12', '', 'leave() {', '}', '', 'step()']);
});

test('texts without a common line are left alone', () => {
  assert.deepEqual(alignTexts('', 'a\r\nb\r\n'), ['', 'a\r\nb\r\n']);
  assert.deepEqual(alignTexts('a\n', 'b\nc\n'), ['a\n', 'b\nc\n']);
});

test('every change takes the same lines on both sides and the content stays the same', () => {
  let seed = 7;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (const size of [...Array(2000).fill(12), ...Array(200).fill(60), ...Array(10).fill(1500)]) {
    const line = () => ['', '', '}', '    }', '    return;', `code ${random(size)}`][random(6)];
    const a = Array.from({ length: 2 + random(size) }, line);
    const b = [...a];
    for (let n = 1 + random(3); n; n--) {
      b.splice(random(b.length + 1), random(size / 3), ...Array.from({ length: random(size / 3) }, line));
    }
    if (!a.some((each) => b.includes(each))) continue;
    const [left, right] = rows(a.map((each) => `${each}\n`).join(''), b.map((each) => `${each}\n`).join(''));
    assert.deepEqual(left.filter((each) => each !== ' '), a);
    assert.deepEqual(right.filter((each) => each !== '  '), b);
    for (const { a0, a1, b0, b1 } of shiftChanges(left, right, compare(left, right))) assert.deepEqual([a0, a1], [b0, b1]);
  }
});
