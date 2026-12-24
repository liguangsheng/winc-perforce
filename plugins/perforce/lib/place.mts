// 工作区中文件的位置。p4 使用主机上的本机写法，Winc 使用 `{path}` 或 `{remote: {host, path}}`。

import type { Location, Workspace } from './protocol.mts';

const DRIVE = /^[A-Za-z]:[\\/]/;

export class Place {
  /** SSH 主机，本机为 `null`。 */
  readonly host: string | null;
  readonly windows: boolean;
  /** 打开的目录，按主机上的写法。 */
  readonly root: string;

  constructor({ path, remote }: Workspace) {
    this.host = remote?.host ?? null;
    const root = remote ? fromWire(remote.path) : (path ?? '');
    this.windows = DRIVE.test(root) || root.startsWith(String.raw`\\`);
    this.root = root.length > 3 ? root.replace(/[\\/]+$/, '') : root;
  }

  get remote(): boolean {
    return this.host !== null;
  }

  get separator(): string {
    return this.windows ? '\\' : '/';
  }

  /** 打开的目录中的全部文件，写作 p4 的文件参数。 */
  get everything(): string {
    return `${escapeSpec(this.root.replace(/[\\/]+$/, ''))}${this.separator}...`;
  }

  /** 返回主机路径 `path` 交给 Winc 的写法。 */
  location(path: string): Location {
    return this.host === null ? { path } : { remote: { host: this.host, path: toWire(path) } };
  }

  /** 返回比较路径用的键，Windows 上不区分大小写和分隔符。 */
  #key(native: string): string {
    return this.windows ? native.replaceAll('/', '\\').toLowerCase() : native;
  }

  /** 打开的目录是否是 `folder` 本身或在它之下。 */
  isUnder(folder: string): boolean {
    const path = this.#key(this.root);
    const parent = this.#key(folder).replace(/[\\/]+$/, '');
    return path === parent || path.startsWith(parent + this.separator);
  }

  /** 返回相对于打开的目录的路径。Perforce 工作区可能更大，目录之外的文件以 `..` 开头。 */
  relative(native: string): string {
    const [base, parts] = [this.root, native].map((path) => path.split(/[\\/]/).filter(Boolean));
    let same = 0;
    while (same < base.length && same < parts.length && this.#key(base[same]) === this.#key(parts[same])) same++;
    if (!same) return native;
    return [...base.slice(same).fill('..'), ...parts.slice(same)].join(this.separator);
  }
}

/** Winc 把 Windows 主机的盘符写成路径的第一段，如 `/C:/work`。 */
function fromWire(path: string): string {
  return DRIVE.test(path.slice(1)) ? path.slice(1).replaceAll('/', '\\') : path;
}

function toWire(path: string): string {
  return DRIVE.test(path) ? `/${path.replaceAll('\\', '/')}` : path;
}

/** 按 p4 的规则转义文件名中的特殊字符。 */
function escapeSpec(path: string): string {
  return path.replace(/[%@#*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

export function unescapeSpec(path: string): string {
  return path.replace(/%(25|40|23|2A)/gi, (_, code: string) => String.fromCharCode(parseInt(code, 16)));
}

export function baseName(path: string): string {
  return path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
}

export function dirName(path: string): string {
  return path.slice(0, Math.max(0, path.lastIndexOf('/'), path.lastIndexOf('\\')));
}
