# Synax Harness

Synax Harness is a local-first AI workspace with a Web and Electron client, a CLI, and a Rust runtime. It supports persistent agent sessions, tool approvals, workspaces, Git, terminals, local skills, and multi-agent flows. It also includes a Java SDK for the CLI's Agent Client Protocol entry point.

## Run locally

Use Node.js 22, npm, and Rust with Cargo. The Rust runtime also requires a C/C++ toolchain and libclang.

```sh
npm ci
npm run runtime-sidecar:build
npm run dev
```

The development command prints the Web URL. Configure a model provider in Settings to start an agent session.

```sh
npm run cli -- --help
npm run dev:desktop
```

To serve the production Web build, run `npm run build`, `npm run client:build`, and `npm run start:web`. Build a local desktop installer on its target OS with `npm run make:desktop`.

The CLI and installed desktop app default to `~/.synax/v3`. Use `DATA_ROOT` to select a different directory. The development commands use the `web-dev` and `desktop-dev` profiles under `~/.synax`.

## Project layout

- `services/local-node` contains the API and agent orchestration.
- `runtime-sidecar` contains the Rust runtime, session storage, and native tools.
- `packages` contains shared contracts, protocol, and memory code.
- `client`, `electron`, and `cli` provide the user entry points.
- `computer-use-helper` provides the separately permissioned desktop helper.
- `sdk/java` and `demo/java8-chat-server` show how to embed the ACP client.

The version is defined in `.env.version`. Use `npm run version:sync` to update the manifests. Licensed under Apache 2.0. [Synax upstream](https://github.com/coldmint9/Synax)
