// 确定变更列表中的一个文件要比较哪两个版本，在 Winc 的差异视图中显示。

import { setTimeout as wait } from 'node:timers/promises';

import { t } from './i18n.mjs';
import { alignTexts } from './align.mjs';
import { baseName, unescapeSpec } from './place.mjs';

/** Winc 在用户操作后 5 秒内接受新开的差异标签，留出打开所需的时间。 */
const PATIENCE = 3500;
/** `winc/showDiff` 的消息上限为 1 MiB，包括 JSON 转义。 */
const MAX_MESSAGE = 1_000_000;

/** 比较的每一侧为 `{title, load, location}`：`load` 读取文字，工作区中的文件另有 Winc 写法的位置。 */
export class Diffs {
  #app;
  /** 第几次比较。之前的比较即使稍后读完也不再显示。 */
  #serial = 0;

  constructor(app) {
    this.#app = app;
  }

  /** 签出的文件与已同步的版本比较。 */
  opened({ path, action, type, base }) {
    const left = base ? this.#stored(base) : missing(t('diff.added'));
    const right = action.includes('delete') ? missing(t('diff.deleted')) : this.#workspace(path);
    return this.#show(baseName(path), type, left, right);
  }

  /** 已提交的文件与前一版本比较，搁置的文件与它所基于的版本比较。 */
  async described({ depot, name, rev, action, type, shelf }) {
    const own = shelf ? `${depot}@=${shelf}` : `${depot}#${rev}`;
    const previous = shelf ? rev : rev - 1;
    let base = previous > 0 && !['add', 'branch'].includes(action) ? `${depot}#${previous}` : null;
    if (action === 'move/add') base = shelf ? null : await this.#app.changes.origin(own);
    const left = base ? this.#stored(base) : missing(t('diff.added'));
    const right = action.includes('delete') ? missing(t('diff.deleted')) : this.#stored(own);
    return this.#show(baseName(name), type, left, right);
  }

  async #show(name, type, left, right) {
    const { host, settings } = this.#app;
    if (/binary|apple|resource|symlink|utf16/.test(type ?? '')) return host.notify(t('diff.binary', { file: name }));
    const serial = ++this.#serial;
    // 工作区中的文件不补行时交给 Winc 自己读取，可以直接编辑。
    const live = ({ title, location }) => (location && !settings.align ? { title, ...location } : null);
    const read = async (side) => live(side) ?? { title: side.title, text: await side.load() };
    const reading = Promise.all([left, right].map(read));
    // 读取较慢时先打开标签，读完后更新。
    if (!(await Promise.race([reading, wait(PATIENCE)]))) {
      const waiting = (side) => live(side) ?? { title: side.title, text: t('loading') };
      await this.#open(serial, waiting(left), waiting(right));
    }
    const [a, b] = await reading;
    if (serial !== this.#serial) return;
    if (settings.align) [a.text, b.text] = alignTexts(a.text, b.text);
    await this.#open(serial, a, b);
  }

  async #open(serial, left, right) {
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
  #stored(spec) {
    const [, path, version] = /^(.*?)([#@][^#@]*)$/.exec(spec);
    return { title: `${version} ${baseName(unescapeSpec(path))}`, load: () => this.#app.changes.print(spec) };
  }

  #workspace(path) {
    const location = this.#app.place.location(path);
    const load = async () => {
      const { text, base64 } = await this.#app.rpc.request('winc/readFile', location);
      return text ?? this.#app.session.p4.decode(Buffer.from(base64, 'base64'));
    };
    return { title: baseName(path), location, load };
  }
}

const missing = (title) => ({ title, load: async () => '' });
