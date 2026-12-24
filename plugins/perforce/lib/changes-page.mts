// 侧栏的页面：当前工作区待提交的变更列表，点击文件查看差异。

import { DEFAULT } from './changes.mts';
import type { DescribedChange, DescribedFile, OpenedFile, PendingChange } from './changes.mts';
import { t } from './i18n.mts';
import { baseName, dirName } from './place.mts';
import type { PageNode } from './protocol.mts';
import { View, chevron, clip, column, dim, letter, muted, notice, row, text } from './view.mts';

/** 每个变更列表起初显示的文件数，以及每次增加的数量。 */
const FILES = 100;
/** 整页至多显示的文件数，每个占两个节点，一页的上限为 4096 个。 */
const MAX_FILES = 1500;
/** 默认宽度的侧栏中一行大约容纳的宽度，以字号为单位。更长的内容截短，每个文件因此只占一行。 */
const LINE = 18.5;
/** 标题行的箭头和它与文字的间距所占的宽度。 */
const ARROW = 1.4;
/** 每一级缩进的空格数，与文件树的缩进大致同宽。变更列表之下是文件和搁置的文件，后者之下是它的文件。 */
const INDENT = 5;
const MAX_DESCRIPTION = 2000;

export class ChangesPage extends View {
  /** 展开或收起过的部分的键，变更列表起初展开，搁置的文件起初收起。 */
  #flipped = new Set<string>();
  /** 展开后读取的内容，键为编号，正在读取时没有。 */
  #details = new Map<string, DescribedChange>();
  /** 显示的文件数不同于 {@link FILES} 的变更列表。 */
  #shown = new Map<string, number>();
  /** 按编号查看的变更列表的编号。 */
  #found: string | null = null;
  /** 最近查看的文件。 */
  #current: string | null = null;
  /** 本次绘制还可以显示的文件数。 */
  #room = 0;

  reset(): void {
    this.#flipped.clear();
    this.#details.clear();
    this.#shown.clear();
    this.#found = null;
    this.invalidate();
  }

  protected override render(): PageNode[] {
    const { session, changes } = this.app;
    if (!session.ready) return this.#connection();
    const client = clipWidth(session.info.clientName ?? '', LINE - 6.5);
    const header = row(
      this.line('client', [client, dim('  ▾')], () => this.app.switchClient()),
      this.icon('refresh', 'winc:refresh', t('refresh'), () => this.app.refresh()),
      this.icon('find', 'winc:search', t('find.action'), () => this.#find()),
    );
    if (!changes?.pending) return [header, muted(t('loading'))];
    this.#room = MAX_FILES;
    const nodes: PageNode[] = [];
    const found = this.#found && this.#details.get(this.#found);
    if (found) nodes.push(...this.#listFound(found));
    for (const change of changes.pending) nodes.push(...this.#pending(change));
    if (!changes.pending.length) nodes.push(muted(t('pending.none')));
    return [column(header, ...nodes)];
  }

  #connection(): PageNode[] {
    const { app } = this;
    const { status, message, info, place, fingerprint } = app.session;
    const connect = () => app.session.connect();
    const again = this.button('retry', t('retry'), connect, { icon: 'winc:refresh' });
    switch (status) {
      case 'idle':
        return [muted(t('session.idle'))];
      case 'connecting':
        return [muted(t('session.connecting'))];
      case 'missing':
        return [notice('warning', t('session.missing', { host: place?.host ?? t('session.thisMachine') })), again];
      case 'denied':
        return [notice('warning', t('session.denied')), again];
      case 'outside': {
        const where = { folder: place?.root ?? '', client: info.clientName ?? '', root: info.clientRoot ?? '' };
        const change = this.button('switch', t('client.switch'), () => app.switchClient());
        return [notice('info', t('session.outside')), muted(t('session.where', where)), change, again];
      }
      case 'login':
        return [
          notice('info', t('session.login', { user: info.userName ?? '' })),
          this.button('login', t('login.action'), () => app.login(), { primary: true, icon: 'winc:key' }),
          muted(t('login.sso')),
          again,
        ];
      case 'trust':
        if (!fingerprint) return [notice('error', t('session.untrusted')), muted(message), again];
        return [
          notice('warning', t('session.trust')),
          text(fingerprint),
          this.button('trust', t('trust.action'), () => app.session.trust(fingerprint), { icon: 'winc:key' }),
        ];
      default:
        return [notice('error', t('session.failed')), muted(message), again];
    }
  }

  /** 待提交的变更列表和它的文件，之后是搁置的文件。 */
  #pending({ id, description, files, shelved }: PendingChange): PageNode[] {
    const key = `pending:${id}`;
    const open = !this.#flipped.has(key);
    const title = id === DEFAULT ? t('change.default') : `#${id}`;
    const nodes = [this.#header(0, key, open, title, firstLine(description), files.length)];
    if (!open) return nodes;
    const { diffs, place } = this.app;
    const nameOf = ({ path }: OpenedFile) => place?.relative(path) ?? path;
    nodes.push(...this.#files(1, key, files, nameOf, (file) => diffs.opened(file)));
    if (shelved) nodes.push(...this.#shelf(id));
    return nodes;
  }

  /** 变更列表 `id` 搁置的文件，展开时才读取。 */
  #shelf(id: string): PageNode[] {
    const key = `shelf:${id}`;
    const open = this.#flipped.has(key);
    const files = this.#details.get(id)?.files;
    const nodes = [this.#header(1, key, open, t('change.shelved'), '', files?.length, () => this.#read(key, id))];
    if (!open) return nodes;
    return [...nodes, ...(files ? this.#described(2, key, files) : [muted(t('loading'))])];
  }

  /** 按编号查看的变更列表，点击标题关闭。 */
  #listFound({ id, user, description, pending, files }: DescribedChange): PageNode[] {
    const close = () => {
      this.#found = null;
      this.invalidate();
    };
    const about = [user, pending && t('change.shelved')].filter(Boolean).join(' · ');
    const title = this.line('found', [`#${id}`, dim(`  ${about}`)], close, { arrow: chevron(true, 0) });
    return [title, muted(clip(description, MAX_DESCRIPTION)), ...this.#described(1, 'found', files)];
  }

  #described(level: number, key: string, files: DescribedFile[]): PageNode[] {
    if (!files.length) return [muted(t('change.noFiles'))];
    return this.#files(level, key, files, (file) => file.name, (file) => this.app.diffs.described(file));
  }

  /** 缩进 `level` 级、点击后展开或收起的标题行，`expand` 在展开时执行。 */
  #header(
    level: number,
    key: string,
    open: boolean,
    title: string,
    about: string,
    count?: number,
    expand?: () => unknown,
  ): PageNode {
    const flip = () => {
      if (!this.#flipped.delete(key)) this.#flipped.add(key);
      this.invalidate();
      return open ? undefined : expand?.();
    };
    const total = count === undefined ? '' : `  ${count}`;
    const label = clipWidth(about, LINE - ARROW - width(`${indent(level)}${title}  ${total}`));
    const spans = [title, ...(about ? [dim(`  ${label}`)] : []), dim(total)];
    return this.line(`toggle:${key}`, spans, flip, { arrow: chevron(open, level) });
  }

  #files<File extends { action: string }>(
    level: number,
    key: string,
    files: File[],
    nameOf: (file: File) => string,
    open: (file: File) => unknown,
  ): PageNode[] {
    const shown = Math.min(files.length, this.#shown.get(key) ?? FILES, this.#room);
    this.#room -= shown;
    const rows: PageNode[] = files.slice(0, shown).map((file, index) => {
      const id = `file:${key}:${index}`;
      const view = () => {
        this.#current = id;
        this.invalidate();
        return open(file);
      };
      const path = nameOf(file);
      const name = baseName(path);
      const mark = letter(file.action);
      // 目录只留下最后几级，它们最能区分同名的文件。
      const folder = clipStart(dirName(path), LINE - width(`${indent(level)}${mark.text}${name}  `));
      const spans = [indent(level), mark, name, ...(folder ? [dim(`  ${folder}`)] : [])];
      return this.line(id, spans, view, { selected: this.#current === id });
    });
    const rest = files.length - shown;
    if (rest > 0) {
      const more = () => {
        this.#shown.set(key, shown + FILES);
        this.invalidate();
      };
      rows.push(this.button(`files:${key}`, t('files.more', { count: rest }), more, { disabled: this.#room === 0 }));
    }
    return rows;
  }

  async #read(key: string, id: string): Promise<void> {
    try {
      this.#details.set(id, await this.app.connection.changes.describe(id));
    } catch (error) {
      this.#flipped.delete(key);
      throw error;
    } finally {
      this.invalidate();
    }
  }

  /** 按编号查看任意变更列表，包括已提交的和别人搁置的。 */
  async #find(): Promise<void> {
    const value = await this.app.host.input({ title: t('find.action'), placeholder: t('find.hint') });
    const id = value?.trim().replace(/^[#@]/, '');
    if (!id) return;
    if (!/^\d+$/.test(id)) return this.app.host.notify(t('find.invalid', { value: value ?? '' }), 'error');
    this.#details.set(id, await this.app.connection.changes.describe(id));
    this.#found = id;
    this.invalidate();
  }
}

const firstLine = (description: string) => description.split(/\r?\n/, 1)[0];

const indent = (level: number) => ' '.repeat(level * INDENT);

/** 各类字符的宽度，以字号为单位。界面字体不等宽，插件也无法量取，只能分档估计，取值偏大以免折行。 */
const WIDTHS: [kind: RegExp, width: number][] = [
  [/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60]/, 1],
  [/\s/, 0.3],
  [/[fijlrtI.,:;'|!()[\]/\\·-]/, 0.37],
  [/[mwMW@%…]/, 0.92],
];
const widthOf = (char: string) => WIDTHS.find(([kind]) => kind.test(char))?.[1] ?? 0.62;
const width = (content: string) => [...content].reduce((total, char) => total + widthOf(char), 0);

/** 截短到宽度 `max`，末尾写作省略号。 */
function clipWidth(content: string, max: number): string {
  if (width(content) <= max) return content;
  let kept = '';
  let used = widthOf('…');
  for (const char of content) {
    used += widthOf(char);
    if (used > max) break;
    kept += char;
  }
  return `${kept}…`;
}

/** 从开头截短到宽度 `max`，剩下的从某一级目录开始。 */
function clipStart(folder: string, max: number): string {
  if (width(folder) <= max) return folder;
  const parts = folder.split(/[\\/]/);
  const separator = folder.includes('\\') ? '\\' : '/';
  let kept = '';
  while (parts.length) {
    const next = kept ? `${parts.at(-1)}${separator}${kept}` : (parts.at(-1) ?? '');
    if (width(`…${separator}${next}`) > max) break;
    kept = next;
    parts.pop();
  }
  return kept ? `…${separator}${kept}` : '';
}
