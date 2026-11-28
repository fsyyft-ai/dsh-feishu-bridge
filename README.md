# dsh-feishu-bridge

面向飞书桥接的 DeepSeek Harness（DSH）Host 插件。

`0.0.1` 是初始化版本，提供 DSH bundle、Host 入口及中英文插件元数据。入口加载时不注册服务或事件，也不连接飞书。

## 本地开发

使用 Node.js 24 或更新版本和 npm。在仓库根目录执行以下命令。

```sh
npm ci
npm run typecheck
npm test
npm pack
```

TypeScript 源码位于 `src/`，构建会在 `dist/` 生成 ESM 和类型声明。`npm pack` 会先构建，再生成可分发的 `dsh-feishu-bridge-0.0.1.tgz`。测试会实际打包，并在临时目录离线安装包，检查入口、DSH patch 和导出的资源。

## DSH 兼容性与分发

包清单将 DSH 版本范围声明为 `>=0.2.2-rc.5 <0.3.0`，脚手架依据 `0.2.2-rc.5` 随附的官方插件文档编写。

公共 npm registry 已有同名包。请从 `fsyyft-ai/dsh-feishu-bridge` 仓库获取打包文件，或检出仓库并构建后，在 DSH 插件管理器中选择本地仓库目录。

## 许可证

本项目采用 [MIT 许可证](LICENSE)，允许商用。分发副本或软件的重要部分时，须保留版权声明和许可证文本。
