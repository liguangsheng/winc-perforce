// 读取 `p4 -G` 的输出：一串 Python marshal 格式的字典，字符串带有字节长度，内容原样保留。
//
// `p4 -Mj` 的 JSON 会把不是 UTF-8 的字节换成 U+FFFD，中文 Windows 连接非 Unicode 模式的服务器时
// 路径因此无法还原，本机的命令都用这种格式。

export type Marshalled = string | number | MarshalledRecord;

export interface MarshalledRecord {
  [key: string]: Marshalled;
}

/** 解析 `buffer` 中的全部字典，`decode` 把字节转换为文字。 */
export function parseMarshal(buffer: Buffer, decode: (bytes: Buffer) => string): Marshalled[] {
  let at = 0;
  const value = (): Marshalled => {
    const type = String.fromCharCode(buffer[at++]);
    if (type === 's') {
      const length = buffer.readInt32LE(at);
      const start = at + 4;
      at = start + length;
      return decode(buffer.subarray(start, at));
    }
    if (type === 'i') {
      at += 4;
      return buffer.readInt32LE(at - 4);
    }
    if (type === '{') {
      const record: MarshalledRecord = {};
      while (buffer[at] !== 0x30) {
        const key = String(value());
        record[key] = value();
      }
      at++;
      return record;
    }
    const near = decode(buffer.subarray(Math.max(0, at - 1), at + 200));
    throw new SyntaxError(`Unexpected p4 output: ${near}`);
  };
  const records: Marshalled[] = [];
  while (at < buffer.length) records.push(value());
  return records;
}
