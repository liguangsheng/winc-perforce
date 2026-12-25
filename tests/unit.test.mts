import assert from 'node:assert/strict';
import { test } from 'node:test';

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
