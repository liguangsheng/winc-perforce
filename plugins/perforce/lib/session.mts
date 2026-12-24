// 与 Perforce 服务器的连接：读取连接信息，确认打开的目录属于哪个工作区，登录和信任指纹。

import { legacyEncoding } from './encoding.mts';
import { type FailureKind, type Log, P4, P4Error } from './p4.mts';
import { type Place, unescapeSpec } from './place.mts';
import type { Settings } from './protocol.mts';
import type { Rpc } from './rpc.mts';

/** `idle` 尚未连接，`outside` 目录不在任何工作区中，失败时为 {@link P4Error} 的 `kind`。 */
export type Status = 'idle' | 'connecting' | 'ready' | 'outside' | FailureKind;

/** `p4 info` 返回的字段。 */
export interface Info {
  userName?: string;
  clientName?: string;
  clientRoot?: string;
  clientHost?: string;
  serverAddress?: string;
  /** Unicode 模式的服务器为 `enabled`。 */
  unicode?: string;
}

/** `p4 clients` 返回的字段。 */
interface ClientStat {
  client: string;
  Root?: string;
  Host?: string;
  Access?: string;
}

/** `p4 where` 返回的一条映射，`unmap` 表示不在工作区的视图中。 */
interface MappingStat {
  depotFile: string;
  path: string;
  unmap?: string;
}

/**
 * 用户的一个工作区。`host` 为它限定的另一台主机，`here` 表示可以在这台主机上使用，并且根目录包含打开的
 * 目录，`used` 为最近使用的时间。
 */
export interface Client {
  name: string;
  root: string;
  host: string;
  here: boolean;
  used: number;
}

export class Session {
  status: Status = 'idle';
  /** 失败时 p4 给出的说明。 */
  message = '';
  info: Info = {};
  /** 打开的目录，没有时为 `null`。 */
  place: Place | null = null;
  /** 当前的连接，每次重新连接都是新的。 */
  p4: P4 | null = null;

  #rpc: Rpc;
  #log: Log;
  #onChange: () => void;
  #settings: Partial<Settings> = {};
  /** 打开的目录在服务器和主机上的位置，都以分隔符结尾。不止一处时后面的优先。 */
  #mappings: { depot: string; path: string }[] = [];
  /** 用户为打开的目录选择的工作区，为空时自动确定。 */
  #chosen = '';

  constructor(rpc: Rpc, log: Log, onChange: () => void) {
    this.#rpc = rpc;
    this.#log = log;
    this.#onChange = onChange;
  }

  get ready(): boolean {
    return this.status === 'ready';
  }

  /** 返回服务器上的文件 `depot` 相对于打开的目录的路径，它不在目录中时返回原来的路径。 */
  relative(depot: string): string {
    const { place } = this;
    const key = (path: string) => (place?.windows ? path.toLowerCase() : path);
    const mapping = this.#mappings.findLast((each) => key(depot).startsWith(key(each.depot)));
    return place && mapping ? place.relative(mapping.path + depot.slice(mapping.depot.length)) : depot;
  }

  /** 换到目录 `place`，断开之前的连接，需要时再连接。 */
  open(place: Place | null, settings: Partial<Settings>): void {
    this.p4?.close();
    this.p4 = null;
    this.info = {};
    this.place = place;
    this.#settings = settings;
    this.#chosen = '';
    this.#update('idle');
  }

  /** 改用工作区 `client`，直到打开别的目录。 */
  choose(client: string): Promise<void> {
    this.#chosen = client;
    return this.connect();
  }

  /** 连接目录所在的服务器，取代之前的连接。 */
  async connect(): Promise<void> {
    const { place } = this;
    if (!place) return;
    this.p4?.close();
    this.info = {};
    this.#mappings = [];
    const { port, user, client, charset, encoding } = this.#settings;
    const legacy = legacyEncoding(encoding);
    const p4 = new P4({ rpc: this.#rpc, log: this.#log, place, port, user, client, charset, legacy });
    this.p4 = p4;
    this.#update('connecting');
    try {
      const status = await this.#open(p4, place);
      if (!p4.closed) this.#update(status);
    } catch (error) {
      if (!(error instanceof P4Error)) throw error;
      if (!p4.closed) this.#update(error.kind, error.message);
    }
  }

  /** 执行命令时发现连接已不可用。 */
  fail({ kind, message }: P4Error): void {
    this.#update(kind, message);
  }

  async login(password: string): Promise<void> {
    await this.p4?.raw(['login'], { input: `${password}\n` });
    await this.connect();
  }

  /** 服务器的指纹，没有出现在说明中或与已信任的不同时为 `null`。 */
  get fingerprint(): string | null {
    if (this.status !== 'trust' || /IDENTIFICATION HAS CHANGED/i.test(this.message)) return null;
    return /\b(?:[0-9A-F]{2}:){15,}[0-9A-F]{2}\b/i.exec(this.message)?.[0] ?? null;
  }

  async trust(fingerprint: string): Promise<void> {
    await this.p4?.raw(['trust', '-i', fingerprint]);
    await this.connect();
  }

  async #open(p4: P4, place: Place): Promise<Status> {
    await this.#readInfo(p4);
    if (this.info.unicode === 'enabled') {
      p4.charset = await this.#charset(p4, place);
      p4.unicode = true;
      // 确定字符集之前，服务器不返回用户名。
      await this.#readInfo(p4);
    }
    if (this.#chosen) {
      await this.#use(p4, this.#chosen);
      await this.#locate(p4, place);
      return 'ready';
    }
    if (await this.#locate(p4, place)) return 'ready';
    if (this.#settings.client) return 'outside';
    const found = (await this.clients(p4, place)).at(0);
    if (!found?.here) return 'outside';
    await this.#use(p4, found.name);
    return (await this.#locate(p4, place)) ? 'ready' : 'outside';
  }

  #use(p4: P4, client: string): Promise<void> {
    p4.client = client;
    return this.#readInfo(p4);
  }

  async #readInfo(p4: P4): Promise<void> {
    const { stats } = await p4.tagged<Info>(['info']);
    if (!p4.closed) this.info = stats[0] ?? {};
  }

  /** 读取打开的目录在服务器上的位置，返回它是否在当前工作区的视图中。 */
  async #locate(p4: P4, place: Place): Promise<boolean> {
    if (!this.info.clientRoot) return false;
    const { stats } = await p4.tagged<MappingStat>(['where'], { file: place.everything, allowErrors: true });
    const mapped = stats.filter(({ unmap }) => unmap === undefined);
    // 两侧都以 `...` 结尾，表示目录中的全部文件。
    const folder = (path: string) => path.replace(/\.{3}$/, '');
    const mappings = mapped.map(({ depotFile, path }) => ({ depot: folder(unescapeSpec(depotFile)), path: folder(path) }));
    if (!p4.closed) this.#mappings = mappings;
    return mapped.length > 0;
  }

  /** 返回当前用户的工作区，`here` 为真的排在最前，其中根目录越深越靠前，其余按最近使用的时间。 */
  async clients(p4 = this.p4, place = this.place): Promise<Client[]> {
    if (!p4 || !place) return [];
    const { userName = '', clientHost = '' } = this.info;
    const { stats } = await p4.tagged<ClientStat>(['clients', '-u', userName]);
    return stats
      .map(({ client, Root: root = '', Host = '', Access }) => {
        const host = Host.toLowerCase() === clientHost.toLowerCase() ? '' : Host;
        return { name: client, root, host, here: !host && root !== '' && place.isUnder(root), used: Number(Access) };
      })
      .sort((a, b) => Number(b.here) - Number(a.here) || (a.here ? b.root.length - a.root.length : 0) || b.used - a.used);
  }

  /**
   * 返回需要在命令行指明的字符集。没有配置 P4CHARSET 时 p4 自行探测并忽略 `-Q`，指明后才能以 UTF-8
   * 输出。用户为这台服务器单独配置的字符集需要沿用。
   */
  async #charset(p4: P4, place: Place): Promise<string> {
    const { charset, port } = this.#settings;
    if (charset) return charset;
    const configured = async (name: string) => {
      const line = await p4.raw(['set', '-q', name]);
      return line.slice(line.indexOf('=') + 1).trim();
    };
    if (await configured('P4CHARSET')) return '';
    const server = port || (await configured('P4PORT'));
    const own = server && (await configured(`P4_${server}_CHARSET`));
    return own || (place.windows ? 'auto' : 'utf8');
  }

  #update(status: Status, message = ''): void {
    this.status = status;
    this.message = message;
    this.#onChange();
  }
}
