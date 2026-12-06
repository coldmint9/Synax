# Synax Harness

Synax Harness 是一套本地优先的 AI 工作台，包含 Web、Electron、CLI 和 Rust 运行时。支持持久化会话、工具授权、工作区、Git、终端、本地技能和多代理流程，也提供通过 CLI 连接 ACP 的 Java SDK。

## 本地启动

需要 Node.js 22、npm、Rust 和 Cargo。构建 Rust 运行时还需要 C/C++ 工具链和 libclang。

```sh
npm ci
npm run runtime-sidecar:build
npm run dev
```

开发命令会输出 Web 地址。在设置中配置模型供应商后即可发起会话。

```sh
npm run cli -- --help
npm run dev:desktop
```

构建并启动生产版 Web 时，依次运行 `npm run build`、`npm run client:build`、`npm run start:web`。在目标操作系统上运行 `npm run make:desktop` 可生成桌面安装包。

CLI 和已安装的桌面版默认使用 `~/.synax/v3`。可通过 `DATA_ROOT` 指定其他目录。Web 与桌面开发命令在 `~/.synax` 下分别使用 `web-dev` 和 `desktop-dev`。

版本定义在 `.env.version`，用 `npm run version:sync` 同步清单。项目采用 Apache 2.0 许可证。[Synax 上游项目](https://github.com/coldmint9/Synax)
