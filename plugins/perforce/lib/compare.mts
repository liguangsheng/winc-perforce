// 与 Winc 相同的逐行比较，用来预知它的差异视图把哪些行对应起来。
//
// 移植自 Winc（https://github.com/DEEIX-AI/winc，GPL-3.0-or-later）的 winc-core：diff.rs 和 diff/compact.rs，
// 后者源自 Git 的 xdiff。
//
// `a` 和 `b` 是左右两侧的各行，也可以是行的编号，相同的行编号相同。

/** 一处改动：左侧的 `[a0, a1)` 行换成了右侧的 `[b0, b1)` 行，从 0 起。 */
export interface Change {
  a0: number;
  a1: number;
  b0: number;
  b1: number;
}

type Lines = readonly (string | number)[];

/** Myers 算法处理的增删行数上限，超过时改为按只出现一次的行切分。 */
const MAX_EDITS = 1000;

/** 返回按位置排列的各处改动。 */
export function compare(a: Lines, b: Lines): Change[] {
  return compareRange(a, b, 0, 0, false);
}

function compareRange(a: Lines, b: Lines, startA: number, startB: number, divide: boolean): Change[] {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < Math.min(a.length, b.length) - head && a.at(-1 - tail) === b.at(-1 - tail)) tail++;
  const [x, y] = [a.slice(head, a.length - tail), b.slice(head, b.length - tail)];
  const [atA, atB] = [startA + head, startB + head];
  if (!x.length && !y.length) return [];
  const whole = [{ a0: atA, a1: atA + x.length, b0: atB, b1: atB + y.length }];
  if (!x.length || !y.length) return whole;
  const found = divide ? null : myers(x, y);
  if (found) return found.map(({ a0, a1, b0, b1 }) => ({ a0: atA + a0, a1: atA + a1, b0: atB + b0, b1: atB + b1 }));
  const anchors = uniqueLines(x, y);
  if (!anchors.length) return whole;
  const changes: Change[] = [];
  let [i, j] = [0, 0];
  for (const [nextI, nextJ] of [...anchors, [x.length, y.length]]) {
    changes.push(...compareRange(x.slice(i, nextI), y.slice(j, nextJ), atA + i, atB + j, false));
    [i, j] = [nextI + 1, nextJ + 1];
  }
  return changes;
}

/** Myers 算法，增删的行数超过 {@link MAX_EDITS} 时返回 `null`。 */
function myers(a: Lines, b: Lines): Change[] | null {
  if (a.length + b.length > MAX_EDITS && fewestEdits(a, b) > MAX_EDITS) return null;
  const limit = Math.min(a.length + b.length, MAX_EDITS);
  const offset = limit + 1;
  const reach = new Int32Array(2 * limit + 3);
  /** 第 `edits` 步之后各对角线 `-edits` 至 `edits` 的终点。 */
  const trace: Int32Array[] = [];
  for (let edits = 0; edits <= limit; edits++) {
    let done = false;
    for (let k = -edits; k <= edits; k += 2) {
      const down = k === -edits || (k !== edits && reach[offset + k - 1] < reach[offset + k + 1]);
      let x = down ? reach[offset + k + 1] : reach[offset + k - 1] + 1;
      while (x < a.length && x - k < b.length && a[x] === b[x - k]) x++;
      reach[offset + k] = x;
      done ||= x >= a.length && x - k >= b.length;
    }
    if (done) return backtrack(trace, a.length, b.length);
    trace.push(reach.slice(offset - edits, offset + edits + 1));
  }
  return null;
}

/** 至少需要增删的行数，即每种行在两侧出现的次数之差的总和。超过上限时不必再逐步尝试。 */
function fewestEdits(a: Lines, b: Lines): number {
  const surplus = new Map<string | number, number>();
  for (const line of a) surplus.set(line, (surplus.get(line) ?? 0) + 1);
  for (const line of b) surplus.set(line, (surplus.get(line) ?? 0) - 1);
  return [...surplus.values()].reduce((total, count) => total + Math.abs(count), 0);
}

/** 从终点回溯，每一步对应删除 `a` 的一行或插入 `b` 的一行，相连的合为一处改动。 */
function backtrack(trace: Int32Array[], x: number, y: number): Change[] {
  const steps: [x: number, y: number, insert: boolean][] = [];
  for (let edits = trace.length; edits > 0; edits--) {
    const at = (k: number) => trace[edits - 1][k + edits - 1];
    const k = x - y;
    const insert = k === -edits || (k !== edits && at(k - 1) < at(k + 1));
    const previous = insert ? k + 1 : k - 1;
    [x, y] = [at(previous), at(previous) - previous];
    steps.push([x, y, insert]);
  }
  const changes: Change[] = [];
  for (const [a0, b0, insert] of steps.reverse()) {
    const [a1, b1] = insert ? [a0, b0 + 1] : [a0 + 1, b0];
    const last = changes.at(-1);
    if (last?.a1 === a0 && last.b1 === b0) Object.assign(last, { a1, b1 });
    else changes.push({ a0, a1, b0, b1 });
  }
  return changes;
}

/** 返回两侧各只出现一次的行的位置 `[i, j]`，取顺序一致的最长的一组。 */
function uniqueLines(a: Lines, b: Lines): [i: number, j: number][] {
  const positions = (lines: Lines) => {
    const seen = new Map<string | number, number | null>();
    for (const [index, line] of lines.entries()) seen.set(line, seen.has(line) ? null : index);
    return seen;
  };
  const [inA, inB] = [positions(a), positions(b)];
  const pairs: [i: number, j: number][] = [];
  for (const [line, i] of inA) {
    const j = inB.get(line) ?? null;
    if (i !== null && j !== null) pairs.push([i, j]);
  }
  /** `ends[n]` 为长度是 `n + 1` 的递增序列中，末尾位置最小的一个在 `pairs` 中的下标。 */
  const ends: number[] = [];
  const previous: (number | undefined)[] = [];
  for (const [index, [, j]] of pairs.entries()) {
    let [low, high] = [0, ends.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (pairs[ends[middle]][1] < j) low = middle + 1;
      else high = middle;
    }
    previous.push(ends[low - 1]);
    ends[low] = index;
  }
  const chain: [i: number, j: number][] = [];
  for (let index = ends.at(-1); index !== undefined; index = previous[index]) chain.push(pairs[index]);
  return chain.reverse();
}

/**
 * 返回 Winc 移动边界之后的改动。它把每处改动上下移动到极限，途中碰到别的改动就并在一起，再退回到与另一侧
 * 的改动相对的位置，Git 也是如此。没有相对的改动时它按缩进选择位置，补行之后不会遇到，这里不处理。
 */
export function shiftChanges(a: Lines, b: Lines, changes: Change[]): Change[] {
  const mark = (length: number, ranges: [start: number, end: number][]) => {
    const marks = new Uint8Array(length + 2);
    for (const [start, end] of ranges) marks.fill(1, start + 1, end + 1);
    return marks;
  };
  const marksA = mark(a.length, changes.map(({ a0, a1 }) => [a0, a1]));
  const marksB = mark(b.length, changes.map(({ b0, b1 }) => [b0, b1]));
  shiftSide(a, marksA, marksB);
  shiftSide(b, marksB, marksA);

  const shifted: Change[] = [];
  for (let [i, j] = [1, 1]; i <= a.length || j <= b.length; i++, j++) {
    const [startI, startJ] = [i, j];
    while (marksA[i]) i++;
    while (marksB[j]) j++;
    if (i > startI || j > startJ) shifted.push({ a0: startI - 1, a1: i - 1, b0: startJ - 1, b1: j - 1 });
  }
  return shifted;
}

/** 移动一侧的改动。`marks` 标出改动的行，下标为行号加 1，`others` 为另一侧的。 */
function shiftSide(lines: Lines, marks: Uint8Array, others: Uint8Array): void {
  const group = new Group(marks);
  const other = new Group(others);
  do {
    if (group.empty) continue;
    let [size, top, facing] = [0, 0, false];
    while (group.end - group.start !== size) {
      size = group.end - group.start;
      while (group.slideUp(lines)) other.previous();
      top = group.end;
      facing = !other.empty;
      while (group.slideDown(lines)) {
        other.next();
        facing ||= !other.empty;
      }
    }
    if (group.end !== top && facing) {
      while (other.empty) {
        group.slideUp(lines);
        other.previous();
      }
    }
  } while (group.next() && other.next());
}

/** 一处改动 `[start, end)`，两处改动之间的每一行也算有一处空的改动，两侧因此可以同步移动。 */
class Group {
  start = 1;
  end = 1;
  #marks: Uint8Array;

  constructor(marks: Uint8Array) {
    this.#marks = marks;
    this.#extend();
  }

  get empty(): boolean {
    return this.start === this.end;
  }

  next(): boolean {
    if (this.end + 1 >= this.#marks.length) return false;
    this.start = ++this.end;
    this.#extend();
    return true;
  }

  previous(): void {
    this.end = --this.start;
    this.#extend();
  }

  /** 上移一行。这处改动之前的一行须与它的最后一行相同。 */
  slideUp(lines: Lines): boolean {
    if (this.start <= 1 || lines[this.start - 2] !== lines[this.end - 2]) return false;
    this.#marks[--this.start] = 1;
    this.#marks[--this.end] = 0;
    this.#extend();
    return true;
  }

  slideDown(lines: Lines): boolean {
    if (this.end > lines.length || lines[this.start - 1] !== lines[this.end - 1]) return false;
    this.#marks[this.start++] = 0;
    this.#marks[this.end++] = 1;
    this.#extend();
    return true;
  }

  /** 并入相邻的改动。 */
  #extend(): void {
    while (this.#marks[this.start - 1]) this.start--;
    while (this.#marks[this.end]) this.end++;
  }
}
