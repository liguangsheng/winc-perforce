// Winc 启动的入口，经标准输入输出与 Winc 交换消息。标准错误写入插件的输出记录。

import { App } from './lib/app.mjs';
import { Rpc } from './lib/rpc.mjs';

new App(new Rpc(process.stdin, process.stdout)).start();
