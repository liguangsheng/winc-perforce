// 测试用的 Winc：启动插件进程，应答它的请求，并记录它显示的内容。

import assert from 'node:assert/strict';
import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type {
  BoxNode,
  ButtonNode,
  Events,
  Notifications,
  PageNode,
  Requests,
  RunResult,
  Settings,
  TreeItem,
  Workspace,
} from '../../plugins/perforce/lib/protocol.mts';
import { Tree, checkTree } from './tree.mts';

const MAIN = fileURLToPath(new URL('../../plugins/perforce/main.mts', import.meta.url));
const MANIFEST = new URL('../../plugins/perforce/plugin.json', import.meta.url);

type NotificationMessage = {
  [Method in keyof Notifications]: { id?: undefined; method: Method; params: Notifications[Method] };
}[keyof Notifications];
type RequestMessage = {
  [Method in keyof Requests]: { id: number; method: Method; params: Requests[Method]['params'] };
}[keyof Requests];

/** 差异的一侧，是文件时没有 `text` 而有文件的位置。 */
interface ShownSide extends Workspace {
  title: string;
  text: string;
}

interface ShownDiff {
  title: string;
  left: ShownSide;
  right: ShownSide;
}

/** {@link Winc.until} 等到的值。 */
type Truthy<Value> = Exclude<Value, false | 0 | '' | null | undefined>;

export class Winc {
  /** 侧栏上的全部节点，以及它更新的次数。 */
  nodes: PageNode[] = [];
  updates = 0;
  diffs: ShownDiff[] = [];
  notices: string[] = [];
  log = '';
  /** 应答输入框的文字。 */
  typed: string | null = null;
  /** 在选择列表中选择的一项，以及最近一次列出的内容。 */
  picked: string | null = null;
  listed: string[] = [];
  /** 与 SSH 主机的连接是否可用。 */
  online = true;

  #trees = new Map<string, Tree>();
  #child: ChildProcessWithoutNullStreams;
  #env: NodeJS.ProcessEnv;
  #nodeTypes: string[];
  #remote: boolean;
  #settings: Settings;
  #buffer = Buffer.alloc(0);

  /** `remote` 为真时工作区位于 SSH 主机，命令经 `winc/run` 运行。`tree` 为假时没有 `tree` 节点。 */
  constructor({
    folder,
    env,
    remote = false,
    tree = true,
    locale = 'zh-CN',
  }: {
    folder: string;
    env: NodeJS.ProcessEnv;
    remote?: boolean;
    tree?: boolean;
    locale?: string;
  }) {
    this.#env = env;
    this.#remote = remote;
    this.#child = spawn(process.execPath, [MAIN], { env, stdio: 'pipe' });
    this.#child.stdout.on('data', (chunk) => this.#receive(chunk));
    this.#child.stderr.on('data', (chunk) => (this.log += chunk));
    // 插件退出时可能还有没写完的应答。
    this.#child.stdin.on('error', () => {});
    const { contributes } = JSON.parse(readFileSync(MANIFEST, 'utf8'));
    const entry = ({ key, default: value }: { key: string; default: unknown }) => [key, value];
    this.#settings = Object.fromEntries(contributes.settings.map(entry)) as Settings;
    this.#nodeTypes = ['text', 'button', 'box', 'svg', ...(tree ? ['tree'] : [])];
    const capabilities = { nodes: this.#nodeTypes };
    const workspace = this.location(folder);
    this.send('winc/initialize', { protocol: 1, capabilities, locale, settings: this.#settings, workspace });
    this.send('winc/pageOpened', { page: 'changes', tab: 1 });
  }

  stop(): Promise<unknown> {
    this.send('winc/exit', {});
    return new Promise((resolve) => this.#child.once('close', resolve));
  }

  location(path: string): Workspace {
    if (!this.#remote) return { path, remote: null };
    const wire = /^[A-Za-z]:/.test(path) ? `/${path.replaceAll('\\', '/')}` : path;
    return { path: null, remote: { host: 'box', path: wire } };
  }

  native({ path, remote }: Workspace): string {
    if (!remote) return path ?? '';
    return /^\/[A-Za-z]:/.test(remote.path) ? remote.path.slice(1).replaceAll('/', '\\') : remote.path;
  }

  /** 用户修改了设置 `changed`。 */
  changeSettings(changed: Partial<Settings>): void {
    this.#settings = { ...this.#settings, ...changed };
    this.send('winc/settingsChanged', { settings: this.#settings });
  }

  send<Method extends keyof Events>(method: Method, params: Events[Method]): void {
    this.#write({ method, params });
  }

  /** 等待 `check` 返回真值，超时后附上页面和插件的输出。 */
  async until<Value>(check: () => Value, what: string): Promise<Truthy<Value>> {
    const deadline = Date.now() + 15_000;
    for (;;) {
      const value = check();
      if (value) return value as Truthy<Value>;
      if (Date.now() > deadline) assert.fail(`Timed out: ${what}\n${this.notices.join('\n')}\n--- page\n${this.text}\n--- log\n${this.log.slice(-2000)}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  /** 侧栏上的全部文字，每个节点一行，树形列表中是显示出来的各项。 */
  get text(): string {
    const lines = (node: PageNode) => (node.type === 'tree' ? this.#treeOf(node).rows.map(({ text }) => text) : [textOf(node)]);
    return this.nodes.flatMap(lines).filter(Boolean).join('\n');
  }

  /** 选中的各行的文字。 */
  get selected(): string[] {
    return this.nodes.flatMap((node) => {
      if (node.type === 'box' && node.selected) return node.children.map((child) => textOf(child).trim());
      if (node.type !== 'tree') return [];
      const { rows, selected } = this.#treeOf(node);
      return rows.filter(({ item }) => item.id === selected).map(({ text }) => text.trim());
    });
  }

  shows(part: string): Promise<boolean> {
    return this.until(() => this.text.includes(part), `"${part}" on the page`);
  }

  /** 点击文字包含 `label` 的第 `index` 个按钮或行。 */
  async click(label: string, index = 0): Promise<void> {
    const clicks = () =>
      this.nodes.flatMap((node): (() => void)[] => {
        if (node.type === 'tree') {
          const rows = this.#treeOf(node).rows.filter(({ text }) => text.includes(label));
          return rows.map(({ item }) => () => this.#clickItem(node.id, item));
        }
        if (!isControl(node, label)) return [];
        return [() => this.send('winc/click', { page: 'changes', tab: 1, id: node.id ?? '' })];
      });
    const click = await this.until(() => clicks()[index], `control "${label}"`);
    click();
  }

  /** 点击文件并返回显示的差异。 */
  async diff(label: string, index?: number): Promise<ShownDiff> {
    const seen = this.diffs.length;
    await this.click(label, index);
    return this.until(() => this.diffs[seen], `diff of ${label}`);
  }

  #treeOf({ id }: { id: string }): Tree {
    return this.#trees.get(id) ?? new Tree();
  }

  /** 选中 `tree` 中的一项，展开或收起它，然后通知插件，顺序与 Winc 相同。 */
  #clickItem(tree: string, item: TreeItem): void {
    const at = { page: 'changes', tab: 1, id: tree };
    const state = this.#treeOf(at);
    if (state.selected !== item.id) {
      state.selected = item.id;
      this.send('winc/change', { ...at, property: 'selected', value: item.id });
    }
    const open = state.toggle(item);
    if (open !== null) this.send('winc/change', { ...at, item: item.id, property: 'expanded', value: open });
    this.send('winc/click', { ...at, item: item.id });
  }

  /** 显示新的内容，仍在页面上的树形列表保留状态。 */
  #render(nodes: PageNode[]): void {
    this.nodes = flatten(nodes);
    for (const { type } of this.nodes) assert.ok(this.#nodeTypes.includes(type), `Unknown node ${type}`);
    const trees = new Map<string, Tree>();
    for (const node of this.nodes) {
      if (node.type !== 'tree') continue;
      const tree = this.#treeOf(node);
      tree.update(node);
      trees.set(node.id, tree);
    }
    this.#trees = trees;
    this.updates++;
  }

  #write(message: object): void {
    const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }));
    this.#child.stdin.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]));
  }

  #receive(chunk: Buffer): void {
    this.#buffer = Buffer.concat([this.#buffer, chunk]);
    for (;;) {
      const header = this.#buffer.indexOf('\r\n\r\n');
      if (header < 0) return;
      const size = Number(/\d+/.exec(this.#buffer.toString('latin1', 0, header))?.[0]);
      if (this.#buffer.length < header + 4 + size) return;
      const message = JSON.parse(this.#buffer.toString('utf8', header + 4, header + 4 + size));
      this.#buffer = this.#buffer.subarray(header + 4 + size);
      this.#handle(message);
    }
  }

  async #handle(message: NotificationMessage | RequestMessage): Promise<void> {
    if (message.method === 'winc/render') this.#render(message.params.nodes);
    if (message.method === 'winc/notify') this.notices.push(message.params.message);
    if (message.id === undefined) return;
    const { id } = message;
    try {
      this.#write({ id, result: await this.#answer(message) });
    } catch (error) {
      const { rpc = -32603, message: reason } = error as Error & { rpc?: number };
      this.#write({ id, error: { code: rpc, message: reason } });
    }
  }

  async #answer({ method, params }: RequestMessage): Promise<Requests[keyof Requests]['result']> {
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
    this.diffs.push(params as ShownDiff);
    return { tab: 2 };
  }

  async #run({ argv: [program, ...args], cwd, stdin = '' }: Requests['winc/run']['params']): Promise<RunResult> {
    assert.ok(this.#remote && program === 'p4', 'Local commands do not go through winc/run');
    if (!this.online) throw Object.assign(new Error('The host is not connected'), { rpc: -32006 });
    const child = spawn(program, args, { cwd: this.native(cwd), env: { ...this.#env, PWD: '/' } });
    const output = { stdout: '', stderr: '' };
    for (const name of ['stdout', 'stderr'] as const) {
      child[name].setEncoding('utf8').on('data', (chunk: string) => (output[name] += chunk));
    }
    // p4 可能没有读完标准输入就退出。
    child.stdin.on('error', () => {});
    child.stdin.end(stdin);
    const code = await new Promise<number | null>((resolve) => child.on('close', resolve));
    return { code, ...output, timedOut: false, stdoutTruncated: false };
  }
}

/** `node` 是否是名为 `label` 的按钮，或者文字包含 `label` 的可以点击的行。 */
function isControl(node: PageNode, label: string): node is ButtonNode | BoxNode {
  if (node.type === 'button') return node.text === label;
  return node.type === 'box' && node.click === true && node.children.some((child) => textOf(child).includes(label));
}

export function textOf(node: PageNode): string {
  if (node.type === 'button') return node.text;
  if (node.type !== 'text') return '';
  return node.spans?.map((span) => (typeof span === 'string' ? span : span.text)).join('') ?? node.text ?? '';
}

/** 展开嵌套的节点，并按 Winc 的规则检查：至多 4096 个，标识唯一且不超过 128 个字符，文字不过多。 */
export function flatten(nodes: PageNode[]): PageNode[] {
  const all: PageNode[] = [];
  const visit = (node: PageNode) => {
    all.push(node);
    if (node.type === 'box') node.children.forEach(visit);
  };
  nodes.forEach(visit);
  const ids = all.flatMap((node) => ('id' in node && node.id ? [node.id] : []));
  assert.ok(all.length <= 4096 && new Set(ids).size === ids.length && ids.every((id) => id.length <= 128), 'Invalid page');
  assert.ok(all.every((node) => textOf(node).length <= 100_000), 'A text is too long');
  const trees = all.flatMap((node) => (node.type === 'tree' ? [checkTree(node)] : []));
  const characters = [...trees.map((tree) => tree.characters), ...all.map((node) => textOf(node).length)];
  assert.ok(characters.reduce((sum, count) => sum + count, 0) <= 1_000_000, 'Too much text');
  assert.ok(trees.reduce((sum, { items }) => sum + items, 0) <= 10_000, 'Too many items');
  assert.ok(Buffer.byteLength(JSON.stringify(nodes)) <= 4 * 1024 * 1024, 'The message is too long');
  return all;
}
