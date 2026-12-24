// 测试用的 Perforce 服务器：在临时目录和本机端口上运行 p4d，与用户自己的配置完全隔离。

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { Codec, legacyEncoding } from '../../plugins/perforce/lib/encoding.mjs';

const P4D = process.env.P4D ?? 'p4d';
const WINDOWS = process.platform === 'win32';

export const available = spawnSync(P4D, ['-V']).status === 0 && spawnSync('p4', ['-V']).status === 0;

async function freePort() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

export class Server {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'winc-p4-')));
  #process;
  #codec;

  constructor({ unicode = false } = {}) {
    this.unicode = unicode;
    this.#codec = new Codec(!unicode && WINDOWS ? legacyEncoding('auto') : null);
  }

  async start() {
    const data = join(this.root, 'server');
    mkdirSync(data);
    if (this.unicode) assert.equal(spawnSync(P4D, ['-r', data, '-xi']).status, 0);
    this.port = `localhost:${await freePort()}`;
    this.#process = spawn(P4D, ['-r', data, '-p', this.port, '-J', 'off', '-L', 'log'], { stdio: 'ignore' });
    for (let attempt = 0; this.#run(['info']).status !== 0; attempt++) {
      assert.ok(attempt < 50, 'p4d did not start');
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    mkdirSync(join(this.root, 'ws'));
    this.p4(['client', '-i'], `Client: alice_ws\nOwner: alice\nRoot: ${join(this.root, 'ws')}\nLineEnd: local\nView:\n\t//depot/... //alice_ws/...\n`);
  }

  async stop() {
    const closed = new Promise((resolve) => this.#process.once('close', resolve));
    this.#process.kill();
    await closed;
    rmSync(this.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }

  /** alice 的环境，不包含用户自己的 P4 配置。 */
  env(client = 'alice_ws') {
    const inherited = Object.entries(process.env).filter(([name]) => !/^(P4|PWD$)/i.test(name));
    return {
      ...Object.fromEntries(inherited),
      P4PORT: this.port,
      P4USER: 'alice',
      P4CLIENT: client,
      P4CONFIG: '',
      P4CHARSET: '',
      P4TICKETS: join(this.root, 'tickets'),
      P4TRUST: join(this.root, 'trust'),
      P4ENVIRO: join(this.root, 'enviro'),
    };
  }

  /** 工作区中的路径。 */
  at(relative) {
    return join(this.root, 'ws', ...relative.split('/'));
  }

  write(relative, content) {
    mkdirSync(dirname(this.at(relative)), { recursive: true });
    writeFileSync(this.at(relative), content);
  }

  #run(args, input) {
    // 没有配置 P4CHARSET，与多数用户第一次连接 Unicode 服务器时相同，p4 需要在命令行指明。
    const flags = this.unicode ? ['-C', WINDOWS ? 'auto' : 'utf8', '-Q', 'utf8'] : [];
    return spawnSync('p4', [...flags, ...args], { env: this.env(), cwd: this.root, input });
  }

  p4(args, input) {
    const run = this.#run(args, input && this.#codec.encode(input));
    assert.equal(run.status, 0, `p4 ${args.join(' ')}: ${run.stderr}${run.stdout}`);
    return this.#codec.decode(run.stdout);
  }

  /** 对工作区中的 `files` 运行命令，文件名经标准输入传入，可以含中文。 */
  open(args, ...files) {
    const paths = files.map((file) => this.at(file));
    if (this.unicode) this.p4(['-x', '-', ...args], paths.join('\n'));
    else this.p4([...args, ...paths]);
  }

  /** 把默认变更列表中的文件存为有编号的变更列表，返回编号。 */
  change(description) {
    const form = this.p4(['change', '-o']);
    return /\d+/.exec(this.p4(['change', '-i'], form.replace('<enter description here>', description.replaceAll('\n', '\n\t'))))[0];
  }

  /** 提交默认变更列表，返回编号。 */
  submit(description) {
    const change = this.change(description);
    this.p4(['submit', '-c', change]);
    return change;
  }
}
