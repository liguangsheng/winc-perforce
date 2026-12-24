// Winc 提供的界面：通知、输入框和选择列表。

import { t } from './i18n.mts';
import type { InputPrompt, Level, PickItem, Requests } from './protocol.mts';
import { type Rpc, RpcError } from './rpc.mts';

export class Host {
  #rpc: Rpc;

  constructor(rpc: Rpc) {
    this.#rpc = rpc;
  }

  notify(message: string, level: Level = 'info'): void {
    this.#rpc.notify('winc/notify', { message, level });
  }

  /** 返回输入的文字，取消时为 `null`。 */
  async input(params: InputPrompt): Promise<string | null> {
    return (await this.#ask('winc/showInput', params))?.value ?? null;
  }

  /** 列出 `items`，起初选中第 `selected` 项，返回选择的序号，取消时为 `null`。 */
  async pick(title: string, items: PickItem[], selected: number): Promise<number | null> {
    // Winc 把标题缩在一行的右端，因此写在筛选框的提示中。
    const params = { title: '', placeholder: title, items: items.slice(0, 1000), selected };
    return (await this.#ask('winc/showPick', params))?.index ?? null;
  }

  async #ask<Method extends 'winc/showInput' | 'winc/showPick'>(
    method: Method,
    params: Requests[Method]['params'],
  ): Promise<Requests[Method]['result'] | null> {
    try {
      return await this.#rpc.request(method, params);
    } catch (error) {
      if (!(error instanceof RpcError)) throw error;
      this.notify(t('input.busy'), 'error');
      return null;
    }
  }
}
