// 读取变更列表：当前工作区待提交的，以及按编号查看的。

import { unescapeSpec } from './place.mjs';
import { P4Error } from './p4.mjs';

const FIELDS = 'depotFile,clientFile,action,change,type,haveRev,movedFile';

export const DEFAULT = 'default';

export class Changes {
  /**
   * 待提交的变更列表 `{id, description, shelved, files}`，有文件的默认变更列表在最前，其余从新到旧。
   * 还没有读到时为 `null`。
   */
  pending = null;

  #p4;
  #client;

  constructor(p4, client) {
    this.#p4 = p4;
    this.#client = client;
  }

  /** 重新读取待提交的变更列表和签出的文件。 */
  async load() {
    const [pending, opened] = await Promise.all([
      this.#p4.tagged(['changes', '-l', '-s', 'pending', '-c', this.#client]),
      this.#p4.tagged(['fstat', '-Ro', '-T', FIELDS, `//${this.#client}/...`]),
    ]);
    const files = opened.stats.filter((record) => record.clientFile).map(openFile);
    this.pending = [{ change: DEFAULT }, ...pending.stats]
      .map((record) => ({
        ...summary(record),
        shelved: record.shelved !== undefined,
        files: files.filter((file) => file.change === record.change),
      }))
      .filter(({ id, files }) => id !== DEFAULT || files.length);
  }

  /** 读取编号为 `id` 的变更列表和它的文件，待提交的列出搁置的文件。 */
  async describe(id) {
    let record = await this.#describe(['-s', id]);
    const pending = record.status === 'pending';
    if (pending) record = await this.#describe(['-s', '-S', id]);
    const files = [];
    for (let i = 0; record[`depotFile${i}`]; i++) {
      files.push({
        depot: record[`depotFile${i}`],
        name: unescapeSpec(record[`depotFile${i}`]),
        action: record[`action${i}`],
        type: record[`type${i}`],
        rev: Number(record[`rev${i}`]) || null,
        shelf: pending ? id : null,
      });
    }
    return { ...summary(record), user: record.user, pending, files };
  }

  async #describe(args) {
    const { stats, messages } = await this.#p4.tagged(['describe', ...args]);
    if (!stats.length) throw new P4Error('failed', messages.join('\n'));
    return stats[0];
  }

  /** 返回版本 `spec`（如 `//depot/a#3`）的内容。 */
  print(spec) {
    return this.#p4.raw(['print', '-q'], { file: spec, content: true });
  }

  /** 返回重命名而来的 `spec` 原来的文件和版本，没有时为 `null`。 */
  async origin(spec) {
    const { stats } = await this.#p4.tagged(['filelog', '-m', '1'], { file: spec });
    const [log = {}] = stats;
    return log['how0,0'] === 'moved from' ? log['file0,0'] + log['erev0,0'] : null;
  }
}

const summary = ({ change, desc = '' }) => ({ id: change, description: desc.trim() });

/** 工作区中签出的文件，`base` 为比较的基准版本，新文件没有。 */
function openFile({ depotFile, clientFile, action, change, type, haveRev, movedFile }) {
  const have = Number(haveRev) || null;
  const created = have === null || ['add', 'branch', 'import'].includes(action);
  return {
    depot: depotFile,
    path: clientFile,
    action,
    change,
    type,
    base: created ? null : `${action === 'move/add' ? movedFile : depotFile}#${have}`,
  };
}
