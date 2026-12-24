// 与 Winc 通信的 JSON-RPC 2.0 通道，按语言服务器协议的方式以 Content-Length 分帧。

const METHOD_NOT_FOUND = -32601;

/** Winc 以错误应答的请求，`code` 为协议中的错误码。 */
export class RpcError extends Error {
  constructor({ code, message }) {
    super(message);
    this.name = 'RpcError';
    this.code = code;
  }
}

export class Rpc {
  #output;
  #handlers = new Map();
  #pending = new Map();
  #nextId = 1;
  #chunks = [];
  #size = 0;
  /** 缓冲达到这个长度之前不必再解析，避免大文档分块到达时反复拼接。 */
  #needed = 0;

  constructor(input, output) {
    this.#output = output;
    input.on('data', (chunk) => this.#receive(chunk));
    input.on('end', () => this.#dispatch({ method: 'winc/exit' }));
  }

  on(method, handler) {
    this.#handlers.set(method, handler);
    return this;
  }

  notify(method, params) {
    this.#send({ method, params });
  }

  /** 发出请求。`signal` 中止时通知 Winc 取消，Winc 随后以错误应答。 */
  request(method, params, { signal } = {}) {
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      const cancel = () => this.notify('$/cancelRequest', { id });
      const settle = (finish) => (value) => {
        signal?.removeEventListener('abort', cancel);
        finish(value);
      };
      this.#pending.set(id, { resolve: settle(resolve), reject: settle(reject) });
      this.#send({ id, method, params });
      signal?.addEventListener('abort', cancel, { once: true });
    });
  }

  #send(message) {
    const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }));
    this.#output.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]));
  }

  #receive(chunk) {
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

  #dispatch({ id, method, params, result, error }) {
    if (method === undefined) {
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
