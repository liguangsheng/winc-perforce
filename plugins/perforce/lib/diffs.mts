// 确定变更列表中的一个文件要比较哪两个版本，在 Winc 的差异视图中显示。

import { setTimeout as wait } from 'node:timers/promises';

import { alignTexts } from './align.mts';
import type { App } from './app.mts';
import type { DescribedFile, OpenedFile } from './changes.mts';
import { t } from './i18n.mts';
import { baseName, unescapeSpec } from './place.mts';
import type { DiffSide, Location } from './protocol.mts';

/** Winc 在用户操作后 5 秒内接受新开的差异标签，留出打开所需的时间。 */
const PATIENCE = 3500;
/** `winc/showDiff` 的消息上限为 1 MiB，包括 JSON 转义。 */
const MAX_MESSAGE = 1_000_000;

/** 比较的一侧：`load` 读取文字，工作区中的文件另有 Winc 写法的位置。 */
interface Side {
  title: string;
  load(): Promise<string>;
  location?: Location;
}

export class Diffs {
  #app: App;
  /** 第几次比较。之前的比较即使稍后读完也不再显示。 */
  #serial = 0;

  constructor(app: App) {
    this.#app = app;
  }

  /** 签出的文件与已同步的版本比较。 */
  opened({ path, action, type, base }: OpenedFile): Promise<void> {
    const left = base ? this.#stored(base) : missing(t('diff.added'));
    const right = action.includes('delete') ? missing(t('diff.deleted')) : this.#workspace(path);
    return this.#show(baseName(path), type, left, right);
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
    const { host, settings } = this.#app;
    if (/binary|apple|resource|symlink|utf16/.test(type)) return host.notify(t('diff.binary', { file: name }));
    const serial = ++this.#serial;
    // 工作区中的文件不补行时交给 Winc 自己读取，可以直接编辑。
    const live = ({ title, location }: Side): DiffSide | null =>
      location && !settings.align ? { title, ...location } : null;
    const read = async (side: Side): Promise<DiffSide> => live(side) ?? { title: side.title, text: await side.load() };
    const reading = Promise.all([read(left), read(right)]);
    // 读取较慢时先打开标签，读完后更新。
    if (!(await Promise.race([reading, wait(PATIENCE)]))) {
      const waiting = (side: Side) => live(side) ?? { title: side.title, text: t('loading') };
      await this.#open(serial, waiting(left), waiting(right));
    }
    const [a, b] = await reading;
    if (serial !== this.#serial) return;
    if (settings.align && 'text' in a && 'text' in b) [a.text, b.text] = alignTexts(a.text, b.text);
    await this.#open(serial, a, b);
  }

  async #open(serial: number, left: DiffSide, right: DiffSide): Promise<void> {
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

  #workspace(path: string): Side {
    const location = this.#app.connection.place.location(path);
    const load = async () => {
      const { text, base64 = '' } = await this.#app.rpc.request('winc/readFile', location);
      return text ?? this.#app.connection.p4.decode(Buffer.from(base64, 'base64'));
    };
    return { title: baseName(path), location, load };
  }
}

const missing = (title: string): Side => ({ title, load: async () => '' });
