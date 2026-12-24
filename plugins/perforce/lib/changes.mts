// 读取变更列表：当前工作区待提交的，以及按编号查看的。

import { type P4, P4Error } from './p4.mts';
import { unescapeSpec } from './place.mts';

const FIELDS = 'depotFile,clientFile,action,change,type,haveRev,movedFile';

/** `p4 fstat` 返回的 {@link FIELDS}。 */
interface FileStat {
  depotFile: string;
  /** 不在工作区视图中的文件没有。 */
  clientFile?: string;
  action: string;
  change: string;
  type?: string;
  haveRev?: string;
  movedFile?: string;
}

/** `p4 changes -l` 返回的字段，有搁置的文件时有 `shelved`。 */
interface ChangeStat {
  change: string;
  desc?: string;
  shelved?: string;
}

/** `p4 filelog -m 1` 返回的最近一次操作的来源。 */
interface FileLog {
  'how0,0'?: string;
  'file0,0'?: string;
  'erev0,0'?: string;
}

/** `p4 describe` 返回的字段，每个文件的字段带有从 0 起的序号。 */
type Description = ChangeStat & { user: string; status: string } & {
  [Field in `${'depotFile' | 'action' | 'type' | 'rev'}${number}`]?: string;
};

/** 工作区中签出的文件，`base` 为比较的基准版本，新文件没有。 */
export interface OpenedFile {
  depot: string;
  path: string;
  action: string;
  change: string;
  type: string;
  base: string | null;
}

/** 已提交或搁置的文件，`shelf` 为搁置它的变更列表。 */
export interface DescribedFile {
  depot: string;
  name: string;
  action: string;
  type: string;
  rev: number | null;
  shelf: string | null;
}

export interface PendingChange {
  id: string;
  description: string;
  shelved: boolean;
  files: OpenedFile[];
}

export interface DescribedChange {
  id: string;
  description: string;
  user: string;
  pending: boolean;
  files: DescribedFile[];
}

export const DEFAULT = 'default';

export class Changes {
  /** 待提交的变更列表，有文件的默认变更列表在最前，其余从新到旧。还没有读到时为 `null`。 */
  pending: PendingChange[] | null = null;

  #p4: P4;
  #client: string;

  constructor(p4: P4, client: string) {
    this.#p4 = p4;
    this.#client = client;
  }

  /** 重新读取待提交的变更列表和签出的文件。 */
  async load(): Promise<void> {
    const [pending, opened] = await Promise.all([
      this.#p4.tagged<ChangeStat>(['changes', '-l', '-s', 'pending', '-c', this.#client]),
      this.#p4.tagged<FileStat>(['fstat', '-Ro', '-T', FIELDS, `//${this.#client}/...`]),
    ]);
    const files = opened.stats.flatMap(openedFile);
    const changes: ChangeStat[] = [{ change: DEFAULT }, ...pending.stats];
    this.pending = changes
      .map((record) => ({
        ...summary(record),
        shelved: record.shelved !== undefined,
        files: files.filter((file) => file.change === record.change),
      }))
      .filter(({ id, files }) => id !== DEFAULT || files.length);
  }

  /** 读取编号为 `id` 的变更列表和它的文件，待提交的列出搁置的文件。 */
  async describe(id: string): Promise<DescribedChange> {
    let record = await this.#describe(['-s', id]);
    const pending = record.status === 'pending';
    if (pending) record = await this.#describe(['-s', '-S', id]);
    const files: DescribedFile[] = [];
    for (let i = 0; ; i++) {
      const depot = record[`depotFile${i}`];
      if (!depot) break;
      files.push({
        depot,
        name: unescapeSpec(depot),
        action: record[`action${i}`] ?? '',
        type: record[`type${i}`] ?? '',
        rev: Number(record[`rev${i}`]) || null,
        shelf: pending ? id : null,
      });
    }
    return { ...summary(record), user: record.user, pending, files };
  }

  async #describe(args: string[]): Promise<Description> {
    const { stats, messages } = await this.#p4.tagged<Description>(['describe', ...args]);
    if (!stats.length) throw new P4Error('failed', messages.join('\n'));
    return stats[0];
  }

  /** 返回版本 `spec`（如 `//depot/a#3`）的内容。 */
  print(spec: string): Promise<string> {
    return this.#p4.raw(['print', '-q'], { file: spec, content: true });
  }

  /** 返回重命名而来的 `spec` 原来的文件和版本，没有时为 `null`。 */
  async origin(spec: string): Promise<string | null> {
    const { stats } = await this.#p4.tagged<FileLog>(['filelog', '-m', '1'], { file: spec });
    const log = stats.at(0);
    return log?.['how0,0'] === 'moved from' ? `${log['file0,0']}${log['erev0,0']}` : null;
  }
}

const summary = ({ change, desc = '' }: ChangeStat) => ({ id: change, description: desc.trim() });

function openedFile({ depotFile, clientFile, action, change, type = '', haveRev, movedFile }: FileStat): OpenedFile[] {
  if (!clientFile) return [];
  const have = Number(haveRev) || null;
  const created = have === null || ['add', 'branch', 'import'].includes(action);
  const base = created ? null : `${action === 'move/add' ? movedFile : depotFile}#${have}`;
  return [{ depot: depotFile, path: clientFile, action, change, type, base }];
}
