// 插件的总控：接收 Winc 的事件，维护连接，读取变更列表并更新侧栏。侧栏没有打开时不运行 p4。

import { ChangesPage } from './changes-page.mts';
import { Changes } from './changes.mts';
import { Diffs } from './diffs.mts';
import { Host } from './host.mts';
import { setLocale, t } from './i18n.mts';
import { type FailureKind, type P4, P4Error } from './p4.mts';
import { Place } from './place.mts';
import type { Settings, Workspace } from './protocol.mts';
import { Rows } from './rows.mts';
import type { Rpc } from './rpc.mts';
import { Session } from './session.mts';

/** 这些失败说明连接已不可用，侧栏改为显示原因。 */
const CONNECTION_FAILURES = new Set<FailureKind>(['missing', 'denied', 'offline', 'connect', 'trust', 'login']);
const CONNECTION_SETTINGS = ['port', 'user', 'client', 'charset', 'encoding'] as const;

/** 已连接时才有的各项。 */
interface Connection {
  place: Place;
  p4: P4;
  changes: Changes;
}

export class App {
  readonly rpc: Rpc;
  readonly host: Host;
  readonly session: Session;
  readonly diffs: Diffs;
  readonly page: ChangesPage;
  settings: Partial<Settings> = {};
  /** 当前工作区的变更列表，没有连接时为 `null`。 */
  changes: Changes | null = null;

  constructor(rpc: Rpc) {
    this.rpc = rpc;
    this.host = new Host(rpc);
    this.session = new Session(rpc, (line) => console.error(line), () => this.#sessionChanged());
    this.diffs = new Diffs(this);
    this.page = new ChangesPage(this, 'changes');
  }

  /** 打开的目录，没有时为 `null`。 */
  get place(): Place | null {
    return this.session.place;
  }

  /** 当前的连接。操作进行到一半时连接可能已断开，此时以 `interrupted` 结束这次操作。 */
  get connection(): Connection {
    const { place, changes } = this;
    const { p4 } = this.session;
    if (!place || !p4 || !changes) throw new P4Error('interrupted', 'Interrupted');
    return { place, p4, changes };
  }

  start(): void {
    this.rpc
      .on('winc/initialize', ({ capabilities, locale, settings, workspace }) => {
        setLocale(locale);
        if (!capabilities.nodes.includes('tree')) this.page.rows = new Rows(this.page);
        this.settings = settings;
        this.#open(workspace);
      })
      .on('winc/settingsChanged', ({ settings }) => {
        const before = this.settings;
        this.settings = settings;
        if (CONNECTION_SETTINGS.every((key) => before[key] === settings[key])) return;
        this.session.open(this.place, settings);
        this.#connect();
      })
      .on('winc/workspaceChanged', (workspace) => this.#open(workspace))
      .on('winc/connectionChanged', ({ host, state }) => {
        if (host === this.place?.host && state === 'connected' && !this.session.ready) this.#connect();
      })
      .on('winc/pageOpened', ({ tab }) => {
        this.page.opened(tab);
        if (this.session.ready) this.run(() => this.refresh());
        else if (this.session.status !== 'connecting') this.#connect();
      })
      .on('winc/pageClosed', () => this.page.closed())
      .on('winc/click', ({ id, item }) => this.page.click(item ?? id))
      .on('winc/change', (change) => {
        if (change.property === 'expanded') this.page.toggle(change.item, change.value);
        else this.page.select(change.id);
      })
      .on('winc/exit', () => process.exit(0));
  }

  /** 执行用户发起的操作并报告失败。 */
  async run(task: () => unknown): Promise<void> {
    try {
      await task();
    } catch (error) {
      if (!(error instanceof P4Error)) {
        console.error(error);
        this.host.notify(error instanceof Error ? error.message : String(error), 'error');
      } else if (CONNECTION_FAILURES.has(error.kind)) {
        this.session.fail(error);
      } else if (error.kind !== 'interrupted') {
        this.host.notify(error.message, 'error');
      }
    }
  }

  /** 重新读取变更列表。 */
  async refresh(): Promise<void> {
    await this.changes?.load();
    this.page.invalidate();
  }

  async login(): Promise<void> {
    const { userName = '', serverAddress = '' } = this.session.info;
    const title = t('login.title', { user: userName, server: serverAddress });
    const password = await this.host.input({ title, password: true });
    if (password) await this.session.login(password);
  }

  /** 选择另一个工作区，之后显示它的变更列表。 */
  async switchClient(): Promise<void> {
    const { session, host } = this;
    const clients = await session.clients();
    const current = clients.findIndex(({ name }) => name === session.info.clientName);
    const items = clients.map(({ name, root, host: elsewhere }) => ({
      label: name,
      detail: [root, elsewhere].filter(Boolean).join(' · '),
    }));
    if (!items.length) return host.notify(t('client.none', { user: session.info.userName ?? '' }));
    const chosen = await host.pick(t('client.switch'), items, Math.max(current, 0));
    if (chosen === null || chosen === current) return;
    this.#forget();
    await session.choose(clients[chosen].name);
  }

  #open(workspace: Workspace | null): void {
    const place = workspace?.path || workspace?.remote ? new Place(workspace) : null;
    this.session.open(place, this.settings);
    this.#connect();
  }

  #connect(): void {
    this.#forget();
    if (this.page.visible) this.run(() => this.session.connect());
  }

  /** 换了工作区，之前的变更列表不再适用。 */
  #forget(): void {
    this.changes = null;
    this.page.reset();
  }

  #sessionChanged(): void {
    const { ready, p4, info } = this.session;
    if (ready && p4) {
      this.changes = new Changes(p4, info.clientName ?? '');
      this.run(() => this.refresh());
    }
    this.page.invalidate();
  }
}
