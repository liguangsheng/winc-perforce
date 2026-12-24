// Winc 插件协议中本插件用到的部分，只有类型。完整的说明在 Winc 的 plugin.schema.json 中。

/** 插件的设置，与清单中声明的一致。 */
export interface Settings {
  align: boolean;
  port: string;
  user: string;
  client: string;
  charset: string;
  encoding: string;
}

/** SSH 主机上的路径，Windows 主机的盘符是路径的第一段，如 `/C:/work`。 */
export interface RemotePath {
  host: string;
  path: string;
}

/** 文件的位置：本机的绝对路径，或 SSH 主机上的路径。 */
export type Location = { path: string } | { remote: RemotePath };

/** 打开的目录，没有打开时两项都没有。 */
export interface Workspace {
  path?: string | null;
  remote?: RemotePath | null;
}

/** Winc 发来的通知，键为方法，值为参数。 */
export interface Events {
  'winc/initialize': {
    protocol: number;
    /** 这个版本的 Winc 支持的功能，`nodes` 为页面节点的种类。 */
    capabilities: { nodes: string[] };
    locale: string;
    settings: Settings;
    workspace: Workspace | null;
  };
  'winc/settingsChanged': { settings: Settings };
  'winc/workspaceChanged': Workspace;
  'winc/connectionChanged': { host: string; state: 'connected' | 'stalled' | 'lost' };
  'winc/pageOpened': { page: string; tab: number };
  'winc/pageClosed': { page: string; tab: number };
  /** `item` 为点击的树形列表中的项。 */
  'winc/click': { page: string; tab: number; id: string; item?: string };
  /** 用户在树形列表中选中了另一项，或者展开、收起了一项。 */
  'winc/change': { page: string; tab: number; id: string } & (
    | { property: 'selected'; value: string | null }
    | { property: 'expanded'; item: string; value: boolean }
  );
  'winc/exit': object;
}

/** 插件发出的通知。 */
export interface Notifications {
  'winc/render': { page: string; tab: number; nodes: PageNode[] };
  'winc/notify': { message: string; level: Level };
  '$/cancelRequest': { id: number };
}

/** 插件发出的请求。 */
export interface Requests {
  'winc/showInput': { params: InputPrompt; result: { value: string | null } };
  'winc/showPick': { params: PickPrompt; result: { index: number | null } };
  'winc/showDiff': { params: { id: string; title: string; left: DiffSide; right: DiffSide }; result: { tab: number } };
  /** 内容不是 UTF-8 时只有 `base64`。 */
  'winc/readFile': { params: Location; result: { text?: string; base64?: string } };
  'winc/run': { params: { argv: string[]; cwd: Location; stdin?: string; timeout: number }; result: RunResult };
}

export type Level = 'info' | 'error';

export interface InputPrompt {
  title: string;
  placeholder?: string;
  password?: boolean;
}

export interface PickItem {
  label: string;
  detail: string;
}

export interface PickPrompt {
  title: string;
  placeholder: string;
  items: PickItem[];
  selected: number;
}

/** 差异的一侧：只读的文字，或者 Winc 自己读取、可以编辑的文件。 */
export type DiffSide = { title: string; text: string } | ({ title: string } & Location);

export interface RunResult {
  /** 被信号终止或超时时为 `null`。 */
  code: number | null;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  timedOut: boolean;
}

/** 段落中的一段文字，字符串没有样式。 */
export type Span = string | { text: string; dim?: boolean; fg?: string };

export type PageNode = TextNode | ButtonNode | BoxNode | SvgNode | TreeNode;

export interface TextNode {
  type: 'text';
  text?: string;
  spans?: Span[];
  muted?: boolean;
  tone?: 'info' | 'warning' | 'error';
}

export interface ButtonNode {
  type: 'button';
  id: string;
  text: string;
  icon?: string;
  tooltip?: string;
  compact?: boolean;
  primary?: boolean;
  disabled?: boolean;
}

export interface BoxNode {
  type: 'box';
  id?: string;
  children: PageNode[];
  direction?: 'row';
  gap?: number;
  click?: boolean;
  selected?: boolean;
}

export interface SvgNode {
  type: 'svg';
  source: string;
  width: number;
  height: number;
}

/** 与 Winc 的文件树外观相同的列表，选中和展开的状态由 Winc 保留。较早的 Winc 没有这种节点。 */
export interface TreeNode {
  type: 'tree';
  id: string;
  items: TreeItem[];
  /** 选中的项，`null` 表示取消选中。与上次给出的相同或没有给出时，保留用户的选择。 */
  selected?: string | null;
}

export interface TreeItem {
  /** 在所在的列表中唯一，内容更新后不变，Winc 据此保留状态。 */
  id: string;
  text: string;
  /** 名称之后的淡色文字，放不下时从末尾截短。 */
  detail?: string;
  /** 没有给出时，Winc 在文字放不下时提示完整的文字。 */
  tooltip?: string;
  icon?: string;
  /** 文件名，决定类型图标。 */
  file?: string;
  mark?: FileMark;
  /** 显示在右端的数量。 */
  count?: number;
  items?: TreeItem[];
  /** 没有子项时也显示箭头。 */
  expandable?: boolean;
  /** 与上次给出的相同或没有给出时，保留用户的选择。 */
  expanded?: boolean;
}

/** 文件的状态，决定名称的颜色和右端的字母。`ignored` 只使名称变淡。 */
export type FileMark = 'added' | 'modified' | 'deleted' | 'renamed' | 'ignored';
