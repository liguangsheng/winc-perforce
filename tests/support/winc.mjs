// 测试用的 Winc：启动插件进程，应答它的请求，并记录它显示的内容。

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const MAIN = fileURLToPath(new URL('../../plugins/perforce/main.mjs', import.meta.url));
const MANIFEST = new URL('../../plugins/perforce/plugin.json', import.meta.url);

export class Winc {
  /** 侧栏上的全部节点。 */
  nodes = [];
  diffs = [];
  notices = [];
  log = '';
  /** 应答输入框的文字。 */
  typed = null;
  /** 在选择列表中选择的一项，以及最近一次列出的内容。 */
  picked = null;
  listed = null;
  /** 与 SSH 主机的连接是否可用。 */
  online = true;

  #child;
  #env;
  #remote;
  #settings;
  #buffer = Buffer.alloc(0);

  /** `remote` 为真时工作区位于 SSH 主机，命令经 `winc/run` 运行。 */
  constructor({ folder, env, remote = false, locale = 'zh-CN' }) {
    this.#env = env;
    this.#remote = remote;
    this.#child = spawn(process.execPath, [MAIN], { env, stdio: 'pipe' });
    this.#child.stdout.on('data', (chunk) => this.#receive(chunk));
    this.#child.stderr.on('data', (chunk) => (this.log += chunk));
    // 插件退出时可能还有没写完的应答。
    this.#child.stdin.on('error', () => {});
    const { contributes } = JSON.parse(readFileSync(MANIFEST, 'utf8'));
    this.#settings = Object.fromEntries(contributes.settings.map((setting) => [setting.key, setting.default]));
    this.send('winc/initialize', { protocol: 1, locale, settings: this.#settings, workspace: this.location(folder) });
    this.send('winc/pageOpened', { page: 'changes', tab: 1 });
  }

  stop() {
    this.send('winc/exit', {});
    return new Promise((resolve) => this.#child.once('close', resolve));
  }

  location(path) {
    if (!this.#remote) return { path, remote: null };
    const wire = /^[A-Za-z]:/.test(path) ? `/${path.replaceAll('\\', '/')}` : path;
    return { path: null, remote: { host: 'box', path: wire } };
  }

  native({ path, remote }) {
    if (!remote) return path;
    return /^\/[A-Za-z]:/.test(remote.path) ? remote.path.slice(1).replaceAll('/', '\\') : remote.path;
  }

  /** 用户修改了设置 `changed`。 */
  changeSettings(changed) {
    this.#settings = { ...this.#settings, ...changed };
    this.send('winc/settingsChanged', { settings: this.#settings });
  }

  send(method, params) {
    this.#write({ method, params });
  }

  /** 等待 `check` 返回真值，超时后附上页面和插件的输出。 */
  async until(check, what) {
    const deadline = Date.now() + 15_000;
    for (;;) {
      const value = check();
      if (value) return value;
      if (Date.now() > deadline) assert.fail(`Timed out: ${what}\n${this.notices.join('\n')}\n--- page\n${this.text}\n--- log\n${this.log.slice(-2000)}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  /** 侧栏上的全部文字，每个节点一行。 */
  get text() {
    return this.nodes.map(textOf).filter(Boolean).join('\n');
  }

  shows(part) {
    return this.until(() => this.text.includes(part), `"${part}" on the page`);
  }

  /** 点击文字包含 `label` 的第 `index` 个按钮或行。 */
  async click(label, index = 0) {
    const matches = (node) => (node.type === 'button' ? node.text === label : node.click && node.children.some((child) => textOf(child).includes(label)));
    const node = await this.until(() => this.nodes.filter(matches)[index], `control "${label}"`);
    this.send('winc/click', { page: 'changes', tab: 1, id: node.id });
  }

  /** 点击文件并返回显示的差异。 */
  async diff(label, index) {
    const seen = this.diffs.length;
    await this.click(label, index);
    return this.until(() => this.diffs[seen], `diff of ${label}`);
  }

  #write(message) {
    const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }));
    this.#child.stdin.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]));
  }

  #receive(chunk) {
    this.#buffer = Buffer.concat([this.#buffer, chunk]);
    for (;;) {
      const header = this.#buffer.indexOf('\r\n\r\n');
      if (header < 0) return;
      const size = Number(/\d+/.exec(this.#buffer.toString('latin1', 0, header))[0]);
      if (this.#buffer.length < header + 4 + size) return;
      const message = JSON.parse(this.#buffer.toString('utf8', header + 4, header + 4 + size));
      this.#buffer = this.#buffer.subarray(header + 4 + size);
      this.#handle(message);
    }
  }

  async #handle({ id, method, params }) {
    if (method === 'winc/render') this.nodes = flatten(params.nodes);
    if (method === 'winc/notify') this.notices.push(params.message);
    if (id === undefined) return;
    try {
      this.#write({ id, result: await this.#answer(method, params) });
    } catch (error) {
      this.#write({ id, error: { code: error.rpc ?? -32603, message: error.message } });
    }
  }

  async #answer(method, params) {
    if (method === 'winc/run') return this.#run(params);
    if (method === 'winc/showInput') return { value: this.typed };
    if (method === 'winc/showPick') {
      this.listed = params.items.map(({ label }) => label);
      return { index: this.picked === null ? null : this.listed.indexOf(this.picked) };
    }
    if (method === 'winc/readFile') {
      const bytes = readFileSync(this.native(params));
      const text = bytes.toString();
      return text.includes('\ufffd') ? { base64: bytes.toString('base64') } : { text };
    }
    assert.equal(method, 'winc/showDiff');
    this.diffs.push(params);
    return { tab: 2 };
  }

  async #run({ argv: [program, ...args], cwd, stdin = '' }) {
    assert.ok(this.#remote && program === 'p4', 'Local commands do not go through winc/run');
    if (!this.online) throw Object.assign(new Error('The host is not connected'), { rpc: -32006 });
    const child = spawn(program, args, { cwd: this.native(cwd), env: { ...this.#env, PWD: '/' } });
    const output = { stdout: '', stderr: '' };
    for (const name of ['stdout', 'stderr']) child[name].setEncoding('utf8').on('data', (chunk) => (output[name] += chunk));
    child.stdin.end(stdin);
    const code = await new Promise((resolve) => child.on('close', resolve));
    return { code, ...output, timedOut: false, stdoutTruncated: false };
  }
}

const textOf = (node) => node.spans?.map((span) => span.text ?? span).join('') ?? node.text ?? '';

/** 展开嵌套的节点，并按 Winc 的规则检查：至多 4096 个，标识唯一且不超过 128 个字符。 */
function flatten(nodes) {
  const all = [];
  const visit = (node) => {
    all.push(node);
    node.children?.forEach(visit);
  };
  nodes.forEach(visit);
  const ids = all.map((node) => node.id).filter(Boolean);
  assert.ok(all.length <= 4096 && new Set(ids).size === ids.length && ids.every((id) => id.length <= 128), 'Invalid page');
  assert.ok(all.every((node) => textOf(node).length <= 100_000), 'A text is too long');
  assert.ok(all.reduce((sum, node) => sum + textOf(node).length, 0) <= 1_000_000, 'Too much text');
  return all;
}
