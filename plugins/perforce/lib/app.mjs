// 插件的总控：接收 Winc 的事件，维护连接，读取变更列表并更新侧栏。侧栏没有打开时不运行 p4。

import { ChangesPage } from './changes-page.mjs';
import { Changes } from './changes.mjs';
import { Diffs } from './diffs.mjs';
import { Host } from './host.mjs';
import { setLocale, t } from './i18n.mjs';
import { P4Error } from './p4.mjs';
import { Place } from './place.mjs';
import { Session } from './session.mjs';

/** 这些失败说明连接已不可用，侧栏改为显示原因。 */
const CONNECTION_FAILURES = new Set(['missing', 'denied', 'offline', 'connect', 'trust', 'login']);
const CONNECTION_SETTINGS = ['port', 'user', 'client', 'charset', 'encoding'];

export class App {
  settings = {};
  /** 当前工作区的变更列表，没有连接时为 `null`。 */
  changes = null;

  constructor(rpc) {
    this.rpc = rpc;
    this.host = new Host(rpc);
    this.session = new Session(rpc, (line) => console.error(line), () => this.#sessionChanged());
    this.diffs = new Diffs(this);
    this.page = new ChangesPage(this, 'changes');
  }

  /** 打开的目录，没有时为 `null`。 */
  get place() {
    return this.session.place;
  }

  start() {
    this.rpc
      .on('winc/initialize', ({ locale, settings, workspace }) => {
        setLocale(locale);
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
      .on('winc/click', ({ id }) => this.page.click(id))
      .on('winc/exit', () => process.exit(0));
  }

  /** 执行用户发起的操作并报告失败。 */
  async run(task) {
    try {
      await task();
    } catch (error) {
      if (error.kind === 'interrupted') return;
      if (!(error instanceof P4Error)) console.error(error);
      if (CONNECTION_FAILURES.has(error.kind)) this.session.fail(error);
      else this.host.notify(error.message, 'error');
    }
  }

  /** 重新读取变更列表。 */
  async refresh() {
    await this.changes.load();
    this.page.invalidate();
  }

  async login() {
    const { userName = '', serverAddress = '' } = this.session.info;
    const title = t('login.title', { user: userName, server: serverAddress });
    const password = await this.host.input({ title, password: true });
    if (password) await this.session.login(password);
  }

  /** 选择另一个工作区，之后显示它的变更列表。 */
  async switchClient() {
    const { session, host } = this;
    const clients = await session.clients();
    const current = clients.findIndex(({ name }) => name === session.info.clientName);
    const items = clients.map(({ name, root, host: elsewhere }) => ({
      label: name,
      detail: [root, elsewhere].filter(Boolean).join(' · '),
    }));
    if (!items.length) return host.notify(t('client.none', { user: session.info.userName }));
    const chosen = await host.pick(t('client.switch'), items, Math.max(current, 0));
    if (chosen === null || chosen === current) return;
    this.#forget();
    await session.choose(clients[chosen].name);
  }

  #open(workspace) {
    this.session.open(workspace?.path || workspace?.remote ? new Place(workspace) : null, this.settings);
    this.#connect();
  }

  #connect() {
    this.#forget();
    if (this.page.visible) this.run(() => this.session.connect());
  }

  /** 换了工作区，之前的变更列表不再适用。 */
  #forget() {
    this.changes = null;
    this.page.reset();
  }

  #sessionChanged() {
    const { ready, p4, info } = this.session;
    if (ready) {
      this.changes = new Changes(p4, info.clientName);
      this.run(() => this.refresh());
    }
    this.page.invalidate();
  }
}
