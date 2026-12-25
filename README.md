# winc-perforce

[Winc](https://winc.si) 的 Perforce 插件在侧栏列出待提交和搁置的变更列表，点击文件即可查看差异。插件在 [plugins/perforce](plugins/perforce)，用法和对齐设置见 [插件说明](plugins/perforce/README.zh-CN.md)。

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

插件通过 `winc/showDiff` 传入服务器上的原文和工作区文件的位置。Winc 负责比较和排版。在支持 [对齐未更改的行](https://github.com/DEEIX-AI/Winc/pull/2830) 的版本中，开启 `editor.diffAlignUnchanged` 即可左右对齐。

## 许可证

GPL-3.0-or-later，与 Winc 相同。
