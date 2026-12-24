// 运行 p4 并读取结果。只使用查询命令，不改动工作区和服务器。
//
// 工作区在本机时直接启动 p4，取得原始字节后自行解码。工作区在 SSH 主机上时经 `winc/run` 在那台
// 主机上运行，输出由 Winc 按 UTF-8 转换。

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

import { Codec } from './encoding.mjs';
import { parseMarshal } from './marshal.mjs';
import { RpcError } from './rpc.mjs';

/** 同时运行的命令数。Winc 对每个插件最多同时执行 8 个 `winc/run`。 */
const MAX_RUNNING = 6;
/** 命令的时限（秒）。 */
const TIMEOUT = 120;

const LOGIN_NEEDED =
  /P4PASSWD\) invalid or unset|session has expired|session was logged out|please login|must login|not logged in|p4 login2?'/i;
const RPC_KINDS = { [-32006]: 'offline', [-32007]: 'missing', [-32010]: 'denied' };

/**
 * p4 命令失败。`kind` 为 `missing`（找不到 p4）、`denied`（未授权）、`offline`（主机断开）、`connect`
 * （连不上服务器）、`trust`（未信任指纹）、`login`、`interrupted`（连接已被取代）或 `failed`。
 */
export class P4Error extends Error {
  constructor(kind, message) {
    super(message.trim());
    this.name = 'P4Error';
    this.kind = kind;
  }
}

/** 与一个服务器、一个工作区的连接。换目录或重新连接时建立新的连接并关闭旧的。 */
export class P4 {
  static #running = 0;
  static #waiting = [];

  /** 以下三项在连接期间确定，空字符串表示沿用环境中的配置。 */
  client;
  charset;
  unicode = false;

  #rpc;
  #log;
  #place;
  #port;
  #user;
  #utf8 = new Codec();
  #legacy;
  #closing = new AbortController();

  constructor({ rpc, log, place, port = '', user = '', client = '', charset = '', legacy = null }) {
    this.#rpc = rpc;
    this.#log = log;
    this.#place = place;
    this.#port = port;
    this.#user = user;
    this.client = client;
    this.charset = charset;
    this.#legacy = new Codec(legacy);
  }

  /** 终止正在运行的命令，之后的命令一律失败。 */
  close() {
    this.#closing.abort();
  }

  get closed() {
    return this.#closing.signal.aborted;
  }

  get #codec() {
    return this.unicode || !this.#place.windows ? this.#utf8 : this.#legacy;
  }

  /**
   * 运行命令，返回带字段的记录 `stats` 和 p4 的说明 `messages`。`file` 为文件参数，`allowErrors` 为真时
   * 出错也返回，由调用者判断。
   */
  async tagged(args, { file, allowErrors = false } = {}) {
    const format = this.#place.remote ? ['-ztag', '-Mj'] : ['-G'];
    const { code, stdout, stderr } = await this.#run(args, { file, flags: format });
    const records = this.#place.remote
      ? parseJsonLines(stdout)
      : parseMarshal(stdout, (bytes) => this.#codec.decode(bytes));
    if (!records.length && code !== 0) throw classify(this.#text(stderr) || `p4 ${args[0]}: ${code}`);
    const stats = records.filter((record) => record.severity === undefined && record.level === undefined);
    const messages = records.filter((record) => record.severity !== undefined);
    const login = messages.find(({ data }) => LOGIN_NEEDED.test(data));
    if (login) throw new P4Error('login', login.data);
    const errors = messages.filter(({ severity }) => Number(severity) >= 3);
    if (errors.length && !allowErrors) throw new P4Error('failed', errors.map(({ data }) => data).join(''));
    return { stats, messages: messages.map(({ data }) => data.trim()) };
  }

  /** 运行命令并返回原样的输出，`input` 为标准输入，`content` 表示输出是文件的内容。 */
  async raw(args, { file, input, content = false } = {}) {
    const { code, stdout, stderr } = await this.#run(args, { file, input });
    const explanation = this.#text(stderr).trim();
    if (code !== 0) throw classify(explanation || this.#text(stdout));
    const output = this.#text(stdout, content);
    // 文件不存在等警告的退出码也是 0。
    if (!output && explanation) throw new P4Error('failed', explanation);
    return output;
  }

  /** 解码不是 UTF-8 的文件内容，写法与 {@link raw} 相同。 */
  decode(bytes) {
    return this.#codec.decodeContent(bytes);
  }

  #globals() {
    const flags = [];
    // p4 优先相信环境变量 PWD，SSH 主机上它是登录时的目录，P4CONFIG 会因此失效，需要指明目录。
    // Windows 没有这个变量，而且命令行无法传递代码页以外的目录名。
    if (this.#place.remote && !this.#place.windows) flags.push('-d', this.#place.root);
    if (this.#port) flags.push('-p', this.#port);
    if (this.#user) flags.push('-u', this.#user);
    if (this.client) flags.push('-c', this.client);
    if (this.charset) flags.push('-C', this.charset);
    // 只改变命令的输出，不影响写入工作区的文件。
    if (this.unicode) flags.push('-Q', 'utf8');
    return flags;
  }

  async #run(args, { file, flags = [], input }) {
    const argv = [...this.#globals(), ...flags];
    if (file === undefined) {
      argv.push(...args);
    } else if (this.#place.windows && !this.unicode) {
      argv.push(...args, file);
    } else {
      // Unicode 模式下 Windows 的命令行参数是 ANSI 代码页，含中文的路径要从标准输入传入。
      argv.push('-x', '-', ...args);
      input = `${file}\n`;
    }
    if (P4.#running >= MAX_RUNNING) await new Promise((resolve) => P4.#waiting.push(resolve));
    P4.#running++;
    const started = Date.now();
    try {
      this.#closing.signal.throwIfAborted();
      return await (this.#place.remote ? this.#onHost(argv, input) : this.#locally(argv, input));
    } catch (error) {
      throw this.closed ? new P4Error('interrupted', 'Interrupted') : error;
    } finally {
      this.#log(`p4 ${[...args, file ?? ''].join(' ').trim()} [${Date.now() - started} ms]`);
      P4.#running--;
      P4.#waiting.shift()?.();
    }
  }

  async #onHost(argv, stdin) {
    const cwd = this.#place.location(this.#place.root);
    const params = { argv: ['p4', ...argv], cwd, stdin, timeout: TIMEOUT };
    let reply;
    try {
      reply = await this.#rpc.request('winc/run', params, { signal: this.#closing.signal });
    } catch (error) {
      if (!(error instanceof RpcError)) throw error;
      throw new P4Error(RPC_KINDS[error.code] ?? 'failed', error.message);
    }
    if (reply.timedOut) throw new P4Error('failed', `p4: no reply in ${TIMEOUT} s`);
    if (reply.stdoutTruncated) throw new P4Error('failed', 'p4: more than 4 MiB of output');
    return reply;
  }

  #locally(argv, input) {
    const program = findProgram();
    if (!program) throw new P4Error('missing', 'p4');
    const { signal } = this.#closing;
    return new Promise((resolve, reject) => {
      const { PWD, ...env } = process.env;
      const options = { cwd: this.#place.root, env, windowsHide: true, signal, timeout: TIMEOUT * 1000 };
      const child = spawn(program, argv, options);
      const [stdout, stderr] = [[], []];
      child.stdout.on('data', (chunk) => stdout.push(chunk));
      child.stderr.on('data', (chunk) => stderr.push(chunk));
      child.on('error', (error) => reject(new P4Error(error.code === 'ENOENT' ? 'missing' : 'failed', error.message)));
      child.on('close', (code) => {
        if (code === null) reject(new P4Error('failed', `p4: no reply in ${TIMEOUT} s`));
        else resolve({ code, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) });
      });
      // p4 可能没有读完标准输入就退出。
      child.stdin.on('error', () => {});
      child.stdin.end(input === undefined ? undefined : this.#codec.encode(input));
    });
  }

  #text(output, content = false) {
    if (typeof output === 'string') return output;
    return content ? this.#codec.decodeContent(output) : this.#codec.decode(output);
  }
}

/** 按 p4 写到标准错误的说明判断失败的种类，这些失败没有结构化的记录。 */
function classify(text) {
  if (LOGIN_NEEDED.test(text)) return new P4Error('login', text);
  if (/p4 trust|authenticity of|IDENTIFICATION HAS CHANGED/i.test(text)) return new P4Error('trust', text);
  if (/Connect to server failed|TCP (connect|receive|send)|SSL (connect|receive)|partner exited/i.test(text)) {
    return new P4Error('connect', text.replace(/^Perforce client error:\s*/i, ''));
  }
  return new P4Error('failed', text);
}

let program;

/** 返回 PATH 中 p4 的绝对路径。Windows 按名称启动程序时会先查找工作目录，不能交给系统查找。 */
function findProgram() {
  if (process.platform !== 'win32') return 'p4';
  program ??= (process.env.PATH ?? '')
    .split(';')
    .map((folder) => folder.replaceAll('"', ''))
    .filter((folder) => isAbsolute(folder))
    .map((folder) => join(folder, 'p4.exe'))
    .find((path) => existsSync(path));
  return program;
}

function parseJsonLines(text) {
  return text
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
}
