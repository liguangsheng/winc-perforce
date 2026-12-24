# winc-perforce

[Winc](https://winc.si) 编辑器的 Perforce 插件：在侧栏列出待提交和搁置的变更列表，点击文件左右对齐地查看差异。插件在 [plugins/perforce](plugins/perforce)，用法见它的 [README](plugins/perforce/README.zh-CN.md)。

## 开发

在 Winc 的「设置 › 插件 › 添加插件 › 加载开发插件」中选择 `plugins/perforce`。

插件用 TypeScript 编写，由 Node.js 22.18 或更新的版本直接运行，不需要编译。`npm install` 只安装类型检查用的工具。

测试对真实的服务器运行，需要 p4 和 p4d，p4d 不在 PATH 中时用环境变量 `P4D` 指明路径。服务器在临时目录中启动，不会使用你自己的 Perforce 配置。

```sh
npm install
npm run check
npm test
winc plugin check plugins/perforce
```

差异左右对齐依赖 Winc 的逐行比较方法，`lib/compare.mts` 与 winc-core 的 `diff.rs` 和 `diff/compact.rs` 保持一致。Winc 升级后如果又出现错位，先对照这两个文件。

## 许可证

GPL-3.0-or-later，与 Winc 相同：`lib/compare.mts` 移植自它的源代码。
