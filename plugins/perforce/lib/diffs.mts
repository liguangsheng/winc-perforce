// 确定变更列表中的一个文件要比较哪两个版本，在 Winc 的差异视图中显示。

import { setTimeout as wait } from 'node:timers/promises';

import type { App } from './app.mts';
import type { DescribedFile, OpenedFile } from './changes.mts';
import { t } from './i18n.mts';
import { baseName, unescapeSpec } from './place.mts';
import type { DiffSide } from './protocol.mts';

/** Winc 在用户操作后 5 秒内接受新开的差异标签，留出打开所需的时间。 */
const PATIENCE = 3500;
/** `winc/showDiff` 的消息上限为 1 MiB，包括 JSON 转义。 */
const MAX_MESSAGE = 1_000_000;

/** 只有服务器上的版本需要插件读取。工作区文件交给 Winc，保留未保存的改动和编辑能力。 */
type Side = DiffSide | { title: string; load(): Promise<string> };

export class Diffs {
  #app: App;
  /** 第几次比较。之前的比较即使稍后读完也不再显示。 */
  #serial = 0;

  constructor(app: App) {
    this.#app = app;
  }

  /** 签出的文件与已同步的版本比较。 */
  opened({ path, action, type, base }: OpenedFile): Promise<void> {
    const name = baseName(path);
    const left = base ? this.#stored(base) : missing(t('diff.added'));
    const right = action.includes('delete')
      ? missing(t('diff.deleted'))
      : { title: name, ...this.#app.connection.place.location(path) };
    return this.#show(name, type, left, right);
  }

  /** 已提交的文件与前一版本比较，搁置的文件与它所基于的版本比较。 */
  async described({ depot, name, rev, action, type, shelf }: DescribedFile): Promise<void> {
    const own = shelf ? `${depot}@=${shelf}` : `${depot}#${rev}`;
    const previous = (rev ?? 0) - (shelf ? 0 : 1);
    let base = previous > 0 && !['add', 'branch'].includes(action) ? `${depot}#${previous}` : null;
    if (action === 'move/add') base = shelf ? null : await this.#app.connection.changes.origin(own);
    const left = base ? this.#stored(base) : missing(t('diff.added'));
    const right = action.includes('delete') ? missing(t('diff.deleted')) : this.#stored(own);
    return this.#show(baseName(name), type, left, right);
  }

  async #show(name: string, type: string, left: Side, right: Side): Promise<void> {
    const { host } = this.#app;
    if (/binary|apple|resource|symlink|utf16/.test(type)) return host.notify(t('diff.binary', { file: name }));
    const serial = ++this.#serial;
    const read = async (side: Side): Promise<DiffSide> =>
      'load' in side ? { title: side.title, text: await side.load() } : side;
    const reading = Promise.all([read(left), read(right)]);

    // 读取较慢时先打开标签。更新同一标签时，Winc 要求文件关联保持不变。
    if (!(await Promise.race([reading, wait(PATIENCE)]))) {
      const waiting = (side: Side) => ('load' in side ? { title: side.title, text: t('loading') } : side);
      await this.#open(serial, waiting(left), waiting(right));
    }
    await this.#open(serial, ...(await reading));
  }

  async #open(serial: number, left: DiffSide, right: DiffSide): Promise<void> {
    if (serial !== this.#serial) return;

    // 标题相同的差异标签会被取代，因此始终只用一个标签。
    const params = { id: `diff-${serial}`, title: t('diff.title'), left, right };
    if (Buffer.byteLength(JSON.stringify(params)) > MAX_MESSAGE) return this.#app.host.notify(t('diff.tooLarge'), 'error');
    try {
      await this.#app.rpc.request('winc/showDiff', params);
    } catch (error) {
      // 用户已点击另一个文件，这次比较被取代。
      if (serial === this.#serial) throw error;
    }
  }

  /** 服务器上的版本 `spec`。差异视图由标题的扩展名得知语言，版本因此写在前面。 */
  #stored(spec: string): Side {
    const [, path, version] = /^(.*?)([#@][^#@]*)$/.exec(spec) ?? ['', spec, ''];
    const title = `${version} ${baseName(unescapeSpec(path))}`;
    return { title, load: () => this.#app.connection.changes.print(spec) };
  }
}

const missing = (title: string): DiffSide => ({ title, text: '' });
