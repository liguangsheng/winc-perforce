// 在较短的一侧补行，使 Winc 的差异视图中没有改动的行左右对齐。
//
// Winc 逐行比较两侧，改动前后行数不同时，附近的内容上下错开。补行使每处改动两侧的行数相同，就不会错开。

import { type Change, compare, shiftChanges } from './compare.mts';

/** 左右两侧各一项。 */
type Pair<Item> = [left: Item, right: Item];
/** 补行之后的一行：两侧的行号，补的行为 `null`。 */
type Row = Pair<number | null>;
type Method = (a: number[], b: number[]) => Change[];

/**
 * 补在左侧和右侧的行。不用空行，否则会与文件中的空行对应；两侧不同，否则补的行会互相对应。复制时混入的
 * 只是空格。
 */
const FILLERS = [' ', '  '];
/** 补行后再比较，对应关系可能随之改变，至多重新补这么多次。 */
const SETTLE_ROUNDS = 6;
/** 隔开相邻改动的次数上限。 */
const SEPARATE_ROUNDS = 30;

/** 返回补行之后的两段文字。没有相同的行时不需要对齐，原样返回。 */
export function alignTexts(before: string, after: string): Pair<string> {
  const lines = both([before, after], splitLines);
  const numbers = new Map<string, number>();
  const number = (line: string) => numbers.get(line) ?? (numbers.set(line, numbers.size), numbers.size - 1);
  const sides = both(lines, (side) => side.map(number));
  const fillers = FILLERS.map(number);
  if (!sides[0].some((line) => sides[1].includes(line))) return [before, after];

  const shown: Method = (a, b) => shiftChanges(a, b, compare(a, b));
  const { rows, settled } = settle(sides, fillers, shown);
  const final = settled ? rows : separate(sides, fillers, shown);
  return both(lines, (side, at) => {
    return final.map(({ [at]: index }) => `${index === null ? FILLERS[at] : side[index]}\n`).join('');
  });
}

/** 对两侧分别执行 `convert`。 */
function both<From, To>([left, right]: Pair<From>, convert: (side: From, at: 0 | 1) => To): Pair<To> {
  return [convert(left, 0), convert(right, 1)];
}

/** 按行拆分，换行符为 LF、CRLF 或单独的 CR。末尾的换行符之后不算一行，开头的字节顺序标记去掉。 */
function splitLines(text: string): string[] {
  const lines = text.replace(/^\ufeff/, '').split(/\r\n|\r|\n/);
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

/** 按 `method` 比较的结果补行，直到补行之后再比较时每处改动都两侧相对。 */
function settle(sides: Pair<number[]>, fillers: number[], method: Method) {
  let changes = method(...sides);
  for (let round = 1; ; round++) {
    const { rows } = pad(sides, changes);
    const seen = method(...fill(sides, rows, fillers));
    const settled = seen.every(isLevel);
    if (settled || round === SETTLE_ROUNDS) return { rows, changes, settled };
    changes = withoutPadding(seen, rows);
  }
}

/**
 * 两处改动离得很近、中间的行又重复时，Winc 会把它们并成一处，上面的方法稳定不下来。在后一处的末尾多补一行，
 * 它就无法移动；仍然不行时在开头也补一行。
 */
function separate(sides: Pair<number[]>, fillers: number[], method: Method): Row[] {
  const { changes } = settle(sides, fillers, compare);
  const extra = changes.map(() => 0);
  for (let round = 1; ; round++) {
    const { rows, spans } = pad(sides, changes, extra);
    const seen = method(...fill(sides, rows, fillers)).filter(isLevel).map(({ a0, a1 }) => `${a0}-${a1}`);
    const moved = spans.map((span) => !seen.includes(span));
    if (!moved.includes(true) || round === SEPARATE_ROUNDS) return rows;
    for (const [index, each] of moved.entries()) if (each && !moved[index + 1] && extra[index] < 2) extra[index]++;
  }
}

/** 一处改动是否两侧相对，即占用相同的行。 */
const isLevel = ({ a0, a1, b0, b1 }: Change) => a0 === b0 && a1 === b1;

/**
 * 排出每一行两侧的行号 `[a, b]`，补的行为 `null`，以及每处改动占用的行 `spans`。`extra` 为 1 时在这处改动
 * 的末尾多补一行，为 2 时开头也补。
 */
function pad([{ length: lengthA }, { length: lengthB }]: Pair<number[]>, changes: Change[], extra: number[] = []) {
  const rows: Row[] = [];
  const spans: string[] = [];
  let [a, b] = [0, 0];
  const add = (endA: number, endB: number) => {
    while (a < endA || b < endB) rows.push([a < endA ? a++ : null, b < endB ? b++ : null]);
  };
  for (const [index, { a0, a1, b0, b1 }] of changes.entries()) {
    add(a0, b0);
    const start = rows.length;
    if (extra[index] > 1) rows.push([null, null]);
    add(a1, b1);
    if (extra[index] > 0) rows.push([null, null]);
    spans.push(`${start}-${rows.length}`);
  }
  add(lengthA, lengthB);
  return { rows, spans };
}

const fill = (sides: Pair<number[]>, rows: Row[], fillers: number[]) =>
  both(sides, (side, at) => rows.map(({ [at]: index }) => (index === null ? fillers[at] : side[index])));

/** 把补行之后的改动换算为原来的行号。 */
function withoutPadding(changes: Change[], rows: Row[]): Change[] {
  const count = (at: 0 | 1) => {
    let total = 0;
    return [0, ...rows.map((row) => (row[at] === null ? total : ++total))];
  };
  const [countA, countB] = [count(0), count(1)];
  return changes.map(({ a0, a1, b0, b1 }) => ({ a0: countA[a0], a1: countA[a1], b0: countB[b0], b1: countB[b1] }));
}
