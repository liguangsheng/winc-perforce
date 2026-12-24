// 侧栏的页面：当前工作区待提交的变更列表，点击文件查看差异。

import { DEFAULT } from './changes.mts';
import type { DescribedChange, DescribedFile, OpenedFile, PendingChange } from './changes.mts';
import { t } from './i18n.mts';
import { baseName, dirName } from './place.mts';
import type { FileMark, PageNode } from './protocol.mts';
import { type Item, View, clip, column, dim, muted, notice, row, text } from './view.mts';
import { clipWidth } from './width.mts';

/** 工作区名称至多的宽度，以字号为单位，在默认宽度的侧栏中与两个按钮排在一行。 */
const MAX_CLIENT = 12;
/**
 * 整页列出的文件的总量，每个文件按路径的字符数加 100 计。Winc 一页至多接受 10000 项、100 万个字符和
 * 4 MiB 的消息，超出时列表不完整，或者整个不显示。
 */
const CAPACITY = 600_000;
const MAX_DESCRIPTION = 2000;
/** 变更列表的说明在标题之后和悬停提示中至多的字符数，后者的上限为 500，包括省略号。 */
const MAX_DETAIL = 200;
const MAX_TOOLTIP = 499;

/** 文件的操作对应的状态，其余的都是修改。 */
const MARKS: Partial<Record<string, FileMark>> = {
  add: 'added',
  branch: 'added',
  import: 'added',
  delete: 'deleted',
  purge: 'deleted',
  archive: 'deleted',
  'move/delete': 'deleted',
  'move/add': 'renamed',
};

export class ChangesPage extends View {
  /** 读取的变更列表，键为编号，正在读取时没有。 */
  #details = new Map<string, DescribedChange>();
  /** 没有读到的变更列表和原因，键为编号。 */
  #failures = new Map<string, string>();
  /** 按编号查看的变更列表的编号。 */
  #found: string | null = null;
  /** 本次绘制还可以列出的文件的总量，见 {@link CAPACITY}。 */
  #room = 0;

  reset(): void {
    this.#details.clear();
    this.#failures.clear();
    this.#found = null;
    this.invalidate();
  }

  protected override render(): PageNode[] {
    const { session, changes } = this.app;
    if (!session.ready) return this.#connection();
    const client = clipWidth(session.info.clientName ?? '', MAX_CLIENT);
    const header = row(
      this.line('client', [client, dim('  ▾')], () => this.app.switchClient()),
      this.icon('refresh', 'winc:refresh', t('refresh'), () => this.app.refresh()),
      this.icon('find', 'winc:search', t('find.action'), () => this.#find()),
    );
    if (!changes?.pending) return [header, muted(t('loading'))];
    this.#room = CAPACITY;
    const found = this.#found && this.#details.get(this.#found);
    const nodes = found ? this.#listFound(found) : [];
    const pending = changes.pending.map((change) => this.#pending(change));
    nodes.push(pending.length ? this.tree('pending', pending) : muted(t('pending.none')));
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

  /** 待提交的变更列表，其中先是签出的文件，然后是搁置的文件。 */
  #pending({ id, description, files, shelved }: PendingChange): Item {
    const { diffs, place } = this.app;
    const key = `pending:${id}`;
    const nameOf = ({ path }: OpenedFile) => place?.relative(path) ?? path;
    const items = this.#files(key, files, nameOf, (file) => diffs.opened(file));
    if (shelved) items.push(this.#shelf(id));
    const detail = clip(description.split(/\r?\n/, 1)[0], MAX_DETAIL);
    return {
      id: key,
      text: id === DEFAULT ? t('change.default') : `#${id}`,
      detail,
      tooltip: detail === description ? undefined : clip(description, MAX_TOOLTIP),
      count: files.length,
      expandable: true,
      expanded: true,
      items,
    };
  }

  /** 变更列表 `id` 搁置的文件，每次展开时读取，读完之前显示上次的。 */
  #shelf(id: string): Item {
    const key = `shelf:${id}`;
    const files = this.#details.get(id)?.files;
    return {
      id: key,
      text: t('change.shelved'),
      icon: 'winc:archive',
      count: files?.length,
      items: files ? this.#described(key, files) : [remark(key, this.#failures.get(id) ?? t('loading'))],
      toggle: (open) => open && this.#read(id),
    };
  }

  /** 按编号查看的变更列表。标题收起时关闭，它与文件之间是完整的说明，两者因此各是一个列表。 */
  #listFound({ id, user, description, pending, files }: DescribedChange): PageNode[] {
    const close = () => {
      this.#found = null;
      this.invalidate();
    };
    const about = [user, pending && t('change.shelved')].filter(Boolean).join(' · ');
    const title = { id: `found:${id}`, text: `#${id}`, detail: about, expandable: true, expanded: true, toggle: close };
    return [
      this.tree('found', [title]),
      muted(clip(description, MAX_DESCRIPTION)),
      this.tree('found-files', this.#described('found', files)),
    ];
  }

  #described(key: string, files: DescribedFile[]): Item[] {
    if (!files.length) return [remark(key, t('change.noFiles'))];
    const { diffs, session } = this.app;
    return this.#files(key, files, (file) => session.relative(file.name), (file) => diffs.described(file));
  }

  /** 列表 `key` 中的文件，点击时执行 `open`。 */
  #files<File extends { depot: string; action: string }>(
    key: string,
    files: File[],
    nameOf: (file: File) => string,
    open: (file: File) => unknown,
  ): Item[] {
    const items: Item[] = [];
    // 每个列表至多占剩余的一半，很长的列表之后仍能列出别的文件。
    const limit = this.#room / 2;
    let used = 0;
    for (const file of files) {
      const path = nameOf(file);
      used += path.length + 100;
      if (used > limit) break;
      const name = baseName(path);
      items.push({
        id: `${key} ${file.depot}`,
        text: name,
        detail: dirName(path),
        file: name,
        mark: MARKS[file.action] ?? 'modified',
        click: () => open(file),
      });
    }
    this.#room -= Math.min(used, limit);
    const rest = files.length - items.length;
    if (rest) items.push(remark(key, t('files.rest', { count: rest })));
    return items;
  }

  async #read(id: string): Promise<void> {
    this.#failures.delete(id);
    this.invalidate();
    try {
      this.#details.set(id, await this.app.connection.changes.describe(id));
    } catch (error) {
      if (error instanceof Error) this.#failures.set(id, error.message);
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

/** 列表 `key` 中的一行说明，代替没有列出的文件。 */
const remark = (key: string, content: string): Item => ({ id: `${key} remark`, text: content, mark: 'ignored' });
