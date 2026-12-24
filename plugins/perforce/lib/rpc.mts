// 与 Winc 通信的 JSON-RPC 2.0 通道，按语言服务器协议的方式以 Content-Length 分帧。

import type { Readable, Writable } from 'node:stream';

import type { Events, Notifications, Requests } from './protocol.mts';

const METHOD_NOT_FOUND = -32601;

interface Failure {
  code: number;
  message: string;
}

/** 收到的消息，没有 `method` 的是应答。 */
interface Message {
  id?: number;
  method?: string;
  params?: object | null;
  result?: unknown;
  error?: Failure;
}

/** 等待应答的请求。 */
interface Waiting {
  resolve(result: unknown): void;
  reject(reason: Error): void;
}

/** Winc 以错误应答的请求，`code` 为协议中的错误码。 */
export class RpcError extends Error {
  readonly code: number;

  constructor({ code, message }: Failure) {
    super(message);
    this.name = 'RpcError';
    this.code = code;
  }
}

export class Rpc {
  #output: Writable;
  #handlers = new Map<string, (params: object) => unknown>();
  #pending = new Map<number, Waiting>();
  #nextId = 1;
  #chunks: Buffer[] = [];
  #size = 0;
  /** 缓冲达到这个长度之前不必再解析，避免大文档分块到达时反复拼接。 */
  #needed = 0;

  constructor(input: Readable, output: Writable) {
    this.#output = output;
    input.on('data', (chunk: Buffer) => this.#receive(chunk));
    input.on('end', () => this.#dispatch({ method: 'winc/exit' }));
  }

  on<Method extends keyof Events>(method: Method, handler: (params: Events[Method]) => unknown): this {
    this.#handlers.set(method, handler as (params: object) => unknown);
    return this;
  }

  notify<Method extends keyof Notifications>(method: Method, params: Notifications[Method]): void {
    this.#send({ method, params });
  }

  /** 发出请求。`signal` 中止时通知 Winc 取消，Winc 随后以错误应答。 */
  request<Method extends keyof Requests>(
    method: Method,
    params: Requests[Method]['params'],
    { signal }: { signal?: AbortSignal } = {},
  ): Promise<Requests[Method]['result']> {
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      const cancel = () => this.notify('$/cancelRequest', { id });
      const settle = <Value,>(finish: (value: Value) => void) => (value: Value) => {
        signal?.removeEventListener('abort', cancel);
        finish(value);
      };
      this.#pending.set(id, { resolve: settle(resolve as (result: unknown) => void), reject: settle(reject) });
      this.#send({ id, method, params });
      signal?.addEventListener('abort', cancel, { once: true });
    });
  }

  #send(message: Message): void {
    const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }));
    this.#output.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]));
  }

  #receive(chunk: Buffer): void {
    this.#chunks.push(chunk);
    this.#size += chunk.length;
    if (this.#size < this.#needed) return;
    let buffer = Buffer.concat(this.#chunks, this.#size);
    this.#needed = 0;
    for (;;) {
      const header = buffer.indexOf('\r\n\r\n');
      if (header < 0) break;
      const length = /content-length:\s*(\d+)/i.exec(buffer.toString('latin1', 0, header));
      const start = header + 4;
      const end = start + Number(length?.[1] ?? 0);
      if (buffer.length < end) {
        this.#needed = end;
        break;
      }
      const body = buffer.toString('utf8', start, end);
      buffer = buffer.subarray(end);
      if (body) this.#dispatch(JSON.parse(body));
    }
    this.#chunks = buffer.length ? [buffer] : [];
    this.#size = buffer.length;
  }

  #dispatch({ id, method, params, result, error }: Message): void {
    if (method === undefined) {
      if (id === undefined) return;
      const waiting = this.#pending.get(id);
      this.#pending.delete(id);
      if (error) waiting?.reject(new RpcError(error));
      else waiting?.resolve(result);
      return;
    }
    const handler = this.#handlers.get(method);
    if (id !== undefined) {
      this.#send({ id, error: { code: METHOD_NOT_FOUND, message: `Unknown method ${method}` } });
      return;
    }
    if (!handler) return;
    // 一条消息处理失败不影响后续消息，原因写入插件的输出记录。
    Promise.resolve()
      .then(() => handler(params ?? {}))
      .catch((reason) => console.error(`${method}: ${reason?.stack ?? reason}`));
  }
}
