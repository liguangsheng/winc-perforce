// 与 Perforce 服务器的连接：读取连接信息，确认打开的目录属于哪个工作区，登录和信任指纹。

import { legacyEncoding } from './encoding.mjs';
import { P4, P4Error } from './p4.mjs';

export class Session {
  /**
   * `idle` 尚未连接，`connecting`，`ready`，`outside` 目录不在任何工作区中，其余为 {@link P4Error} 的
   * `kind`。
   */
  status = 'idle';
  /** 失败时 p4 给出的说明。 */
  message = '';
  /** `p4 info` 的字段。 */
  info = {};
  /** 打开的目录，没有时为 `null`。 */
  place = null;
  /** 当前的连接，每次重新连接都是新的。 */
  p4 = null;

  #rpc;
  #log;
  #onChange;
  #settings = {};
  /** 用户为打开的目录选择的工作区，为空时自动确定。 */
  #chosen = '';

  constructor(rpc, log, onChange) {
    this.#rpc = rpc;
    this.#log = log;
    this.#onChange = onChange;
  }

  get ready() {
    return this.status === 'ready';
  }

  /** 换到目录 `place`，断开之前的连接，需要时再连接。 */
  open(place, settings) {
    this.p4?.close();
    this.p4 = null;
    this.info = {};
    this.place = place;
    this.#settings = settings;
    this.#chosen = '';
    this.#update('idle');
  }

  /** 改用工作区 `client`，直到打开别的目录。 */
  choose(client) {
    this.#chosen = client;
    return this.connect();
  }

  /** 连接目录所在的服务器，取代之前的连接。 */
  async connect() {
    if (!this.place) return;
    this.p4?.close();
    this.info = {};
    const { port, user, client, charset, encoding } = this.#settings;
    const legacy = legacyEncoding(encoding);
    const p4 = new P4({ rpc: this.#rpc, log: this.#log, place: this.place, port, user, client, charset, legacy });
    this.p4 = p4;
    this.#update('connecting');
    try {
      const status = await this.#open(p4);
      if (!p4.closed) this.#update(status);
    } catch (error) {
      if (!(error instanceof P4Error)) throw error;
      if (!p4.closed) this.#update(error.kind, error.message);
    }
  }

  /** 执行命令时发现连接已不可用。 */
  fail({ kind, message }) {
    this.#update(kind, message);
  }

  async login(password) {
    await this.p4.raw(['login'], { input: `${password}\n` });
    await this.connect();
  }

  /** 服务器的指纹，没有出现在说明中或与已信任的不同时为 `null`。 */
  get fingerprint() {
    if (this.status !== 'trust' || /IDENTIFICATION HAS CHANGED/i.test(this.message)) return null;
    return /\b(?:[0-9A-F]{2}:){15,}[0-9A-F]{2}\b/i.exec(this.message)?.[0] ?? null;
  }

  async trust(fingerprint) {
    await this.p4.raw(['trust', '-i', fingerprint]);
    await this.connect();
  }

  async #open(p4) {
    await this.#readInfo(p4);
    if (this.info.unicode === 'enabled') {
      p4.charset = await this.#charset(p4);
      p4.unicode = true;
      // 确定字符集之前，服务器不返回用户名。
      await this.#readInfo(p4);
    }
    if (this.#chosen) {
      await this.#use(p4, this.#chosen);
      return 'ready';
    }
    if (await this.#containsPlace(p4)) return 'ready';
    if (this.#settings.client) return 'outside';
    const [found] = await this.clients(p4);
    if (!found?.here) return 'outside';
    await this.#use(p4, found.name);
    return (await this.#containsPlace(p4)) ? 'ready' : 'outside';
  }

  #use(p4, client) {
    p4.client = client;
    return this.#readInfo(p4);
  }

  async #readInfo(p4) {
    const { stats } = await p4.tagged(['info']);
    if (!p4.closed) this.info = stats[0] ?? {};
  }

  /** 打开的目录是否在当前工作区的视图中。 */
  async #containsPlace(p4) {
    if (!this.info.clientRoot) return false;
    const { stats } = await p4.tagged(['where'], { file: this.place.everything, allowErrors: true });
    return stats.some((mapping) => mapping.unmap === undefined);
  }

  /**
   * 返回当前用户的工作区 `{name, root, host, here}`，最近用过的在前。`host` 为它限定的另一台主机，`here`
   * 表示可以在这台主机上使用，并且根目录包含打开的目录，这样的排在最前，根目录越深越靠前。
   */
  async clients(p4 = this.p4) {
    const { userName, clientHost = '' } = this.info;
    const { stats } = await p4.tagged(['clients', '-u', userName]);
    return stats
      .map(({ client, Root: root = '', Host = '', Access }) => {
        const host = Host.toLowerCase() === clientHost.toLowerCase() ? '' : Host;
        return { name: client, root, host, here: !host && root !== '' && this.place.isUnder(root), used: Number(Access) };
      })
      .sort((a, b) => b.here - a.here || (a.here ? b.root.length - a.root.length : 0) || b.used - a.used);
  }

  /**
   * 返回需要在命令行指明的字符集。没有配置 P4CHARSET 时 p4 自行探测并忽略 `-Q`，指明后才能以 UTF-8
   * 输出。用户为这台服务器单独配置的字符集需要沿用。
   */
  async #charset(p4) {
    const { charset, port } = this.#settings;
    if (charset) return charset;
    const configured = async (name) => {
      const line = await p4.raw(['set', '-q', name]);
      return line.slice(line.indexOf('=') + 1).trim();
    };
    if (await configured('P4CHARSET')) return '';
    const server = port || (await configured('P4PORT'));
    const own = server && (await configured(`P4_${server}_CHARSET`));
    return own || (this.place.windows ? 'auto' : 'utf8');
  }

  #update(status, message = '') {
    this.status = status;
    this.message = message;
    this.#onChange();
  }
}
