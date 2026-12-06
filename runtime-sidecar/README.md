# Native runtime 模块边界

LLM 的远端连接、供应商协议、流式解码、请求策略和重试由 Rust 统一执行。Node 不加载 AI SDK，也不创建供应商客户端；它负责业务配置选择、工具执行、资源访问与保存，以及本地 IPC 和界面事件转换。

```text
src/
  main.rs              进程装配、监听器和关闭顺序
  llm/                 唯一的供应商执行层
    contract.rs        Node/Rust 请求契约
    client.rs          Rig 客户端创建
    request.rs         请求构造、原生选项和托管工具
    messages.rs        消息、附件、工具结果和推理历史映射
    completion.rs      流式生成与完整响应
    policy.rs          思考参数、结构化输出兼容
    cache.rs           缓存键、标记预算与 TTL 顺序
    metadata.rs        明确的内容元数据透传
    retry.rs           可重试判定、指数退避与重试状态

    deadline.rs        上游流式空闲超时
    media.rs           图片、语音、转录的远端传输
    tool_names.rs      工具名称校验和映射
    errors.rs          可分类的供应商错误与工具参数修复
    tokenizer.rs       共享 token 估计
  agent/               模型/工具循环、上下文压缩和完成策略
  runtime/             会话分片、执行租约、输入队列和投影
  transport/           HTTP、WebSocket/本地套接字、线协议和流控
  storage/jsonl/       日志、事务、历史页、资源和恢复
  workspace/           工作区索引
```

`llm` 不依赖 Node 或 `agent`；`agent` 调用 `llm`，`transport` 只负责鉴权、协议边界和连接生命周期。会话使用 `events-v2/` 段日志：每段一个追加文件，控制帧、事件帧与提交帧按批次顺序写入。0.x 旧段格式不再读取。

## 本地接口

- `/provider/stream`：对话及辅助文本，输出统一 NDJSON 事件。
- `/provider/prepare`：只准备请求，不访问远端；供缓存诊断和契约验证使用。返回值不包含 API Key 或自定义请求头。
- `/media/stream`：统一媒体操作，返回预览或最终文件内容；文件的持久化由 Node 资源层完成。
- `/agent-loop/*`：Rust 循环的开始、恢复、上下文、工具结果、取消和事件订阅。

桥接客户端只连接本机，不根据 429/5xx 在 Node 再发起一轮请求。默认重试 10 次，等待从 2 秒翻倍，单次上限 300 秒；开始交付内容后不自动重放已交付内容。取消连接或原生循环会丢弃请求和等待。调用者显式指定的 `maxRetries` 仍由 Rust 执行。

被上游截断的回复不因此结束这一步：`ProviderError::Truncated`（`ResponseError: the reply ended before the provider ended it`）与输出 token 上限走同一条续写路径。`llm/continuation.rs` 把已交付的正文当作上一轮 assistant 消息，在同一 step 内续写补齐，最多 8 次。仍无法完成时以 `OUTPUT_CONTINUATION_LIMIT` 结束，并保留已交付内容。

工具参数被切断时按证据分三档，绝不执行猜出来的内容：只缺闭合括号（截断落在两个值之间）由 `complete_tool_arguments` 补上 `}`/`]` 后照常执行，不丢这一轮；截断落在字符串内部、或兜底后仍不是合法对象的，整批丢弃后重发——`finish_reason` 明确是长度上限时用 `RETRY_TOOLS`，其余情况（上游自己结束、参数却停在一半）用 `REISSUE_CUT`，不再谎报 token 上限；同一 step 连续 4 次仍被切断时以 `TOOL_ARGUMENTS_INCOMPLETE` 结束，提示拆分调用。

请求侧不再继承供应商未知的输出默认值：`resolveMaxOutputTokens` 在未显式配置时按 128000 兜底，并以模型自身输出上限收敛。

可重试的判定以状态为准：408、425、429 和 5xx 重试，其余状态不重试。没有状态码的失败交给 `ProviderError::is_retryable` 分类，因此 `HttpError:` 传输故障和被上游截断的 `ResponseError` 也会重试，而不是直接把会话置为失败。

供应商重试预算耗尽、或失败发生在未纳入供应商重试的位置时，循环仍有一次机会：`agent/runner.rs` 在**尚未向宿主交付任何正文/思考增量**时按 2 秒、4 秒、8 秒退避重试该 step（最多 3 次），并发出 `retry_status` 与 `step-restarted`，宿主据此显示重试状态并在成功后清空。已交付的部分内容不会重放；调用者显式 `maxRetries: 0` 时任何层级都不重试；预算耗尽后仍失败才结束 run 并把会话置为失败。

配置和模型目录中的 `@ai-sdk/*` 字符串仅作为已保存配置的兼容标识，不能用于动态加载 Node 包。新供应商协议或媒体能力应添加在 `llm` 中；不支持的能力明确返回错误。

Responses 完整历史重放默认在最终 HTTP 请求中设置 `store: false`，并合并 `include: ["reasoning.encrypted_content"]`。这样可避开兼容网关对存储请求的 1000 项限制，同时保留本地工具记录和明文/加密思考历史。默认值在 Rig 序列化之后应用，避免其无状态编码过滤 DeepSeek 的明文思考项。显式配置的 `store`、`previous_response_id`、`conversation` 或 `background: true` 保持原语义；此策略不修改 token 预算，也不裁剪历史。

## 结构化运行日志

Rust 使用 `tracing` + `tracing-subscriber` JSON formatter + `tracing-appender`。
所有本项目日志均采用固定事件名和显式字段，不序列化完整请求、错误对象或响应。`stdout` 只输出 `SYNAX_RUNTIME_READY` 握手；诊断日志输出到文件和 `stderr`。

### 保存与查询

- 原生日志：`$DATA_ROOT/logs/runtime.YYYY-MM-DD.jsonl`，时间戳与轮转均使用**系统本地时区**（遵循 `TZ`），时间戳明确带偏移，例如 `2026-10-21T15:26:36.669554+08:00`。最多保留 7 个日期文件，重启不会额外删除历史。桌面默认数据目录为 `~/.synax/v3`（`~/.synax/v2` 为只读兼容源）。文件写入独立于 Node，独立启动 Rust 也可留存诊断信息。
- Node 按行解析 Rust JSON，将原级别、发生时间（保留原时区偏移和微秒精度）、事件字段和 span 关联信息接入现有 `api-YYYY-MM-DD.log` / `events-YYYY-MM-DD.jsonl`；新写入的 Node 日志也带本地时区偏移，文件按宿主本地日期归档并保留 7 天。历史 UTC 日志保持原样。
- `/api/logs` 与 `/api/logs/stats/daily` 包含 Rust 记录，`context.source` 为 `rust-runtime`。`context.sidecarPid`、`generation` 区分进程重启，`context.spans` 保留完整链路，同时将关联字段放到 context 顶层便于查询。
- 存储目录 `runtime-sidecar/jsonl` 是会话数据与恢复日志；诊断日志位于上述 `logs` 目录。

### 配置

| 环境变量 | 行为 |
| --- | --- |
| `LOG_LEVEL` | 默认 `info`，支持 `trace/debug/info/warn/error`；`fatal` 映射为 `error`，`silent/off` 禁用 Rust 日志。默认只启用本项目 target。 |
| `RUST_LOG` | 优先于 `LOG_LEVEL`，支持按模块过滤。非法配置回退到 `LOG_LEVEL` 并产生告警。Rust 已过滤的记录进入 Node 后不再受 Node 全局级别二次过滤。 |
| `SYNAX_HISTORY_ENGINE` | 会话历史的存储引擎。默认 `v3`：store root 位于 `v3` 数据根下时读写帧日志，并把它按启动逐批迁移到 v3；store root 不在 `v3` 数据根下时自动退回 v2。`v2` 为显式回滚开关。 |
| `SYNAX_RUNTIME_LOG_DIR` | 覆盖原生日志目录。受管进程默认由 supervisor 指定为当前数据根下的 `logs`；独立进程依次使用此变量、`DATA_ROOT/logs`、`SYNAX_RUNTIME_STORE_PATH` 的数据根下 `logs`。 |

仅调试模型与 Agent 循环，保留其余模块的正常日志：

```sh
RUST_LOG='off,synax_runtime_sidecar=info,synax_runtime_sidecar::llm=debug,synax_runtime_sidecar::agent=debug' npm run dev
```

读取原生日志，或筛选失败与重试：

```sh
tail -F "$HOME/.synax/v2/logs/runtime.$(date +%F).jsonl"
rg 'provider.failed|provider.retry_scheduled|agent.model_retry_scheduled|agent.failed' "$HOME/.synax/v2/logs"/runtime.*.jsonl
```

### 覆盖与关联

| 路径 | 事件与字段 |
| --- | --- |
| 进程 | `runtime.starting/ready/stopping/stopped/failed/panic/service_failed/task_failed`；PID、版本、启动阶段、退出原因、监听端口。 |
| HTTP / socket | `http.received/completed/rejected/failed`、`transport.failed/auth_rejected/backpressure`、`runtime.command_completed/command_failed`；请求 ID、连接 ID、已知路由、状态码、操作名、会话 ID、耗时。正常请求细节为 debug。 |
| LLM / 媒体 | `provider.started/usage/completed/failed/cancelled`；供应商、模型、协议/操作、请求 ID、耗时、token 用量、错误类别和 HTTP 状态。 |
| 重试 | `provider.retry_scheduled/retrying/recovered/retries_exhausted/retry_skipped`、`agent.model_retry_scheduled`；次数、预算、等待时间、是否已交付内容。 |
| Agent | `agent.started/resumed/phase/tools_waiting/tools_ready/tool_result/completed/cancel_requested/cancelled/failed/terminal_commit_failed`；loop/session/run ID、步骤、阶段、工具调用 ID、等待耗时、结果状态。 |
| 存储 | `storage.opened/session_loaded/flushed/tail_recovered/io_failed/append_failed/sync_failed/corrupt/checkpoint_failed`；耗时、恢复偏移、错误类别、OS 错误码。 |

关联 span 在只启用 warn/error 时也保留；异步任务显式继承上下文，stream 每次 poll 时进入 span，避免并发请求串线。模型流只记录边界和用量，不逐 token 写日志。提示词、思考与输出正文、工具参数/结果、API Key、请求头、URL 查询串和上游原始错误正文不会进入本项目的结构化日志。panic 只记录源码位置。显式用宽泛的 `RUST_LOG=trace` 开启第三方库日志会超出这一字段约束，排查时应使用上述模块过滤。

### 性能与故障行为

文件与 stderr 各有一个后台写线程和 8192 条容量的独立队列；Rust 调用线程负责结构化格式化，I/O 在线程外执行。队列满时丢弃诊断记录以保证 runtime 继续运行，每 30 秒及退出前上报 `logging.dropped`。写入失败计数通过 `logging.write_failed` 上报；文件初始化失败产生 `logging.file_unavailable`，stderr 仍可接入 Node。Node 接收端限制单行大小为 64 Ki 字符，超长记录产生 `logging.line_dropped`，随后恢复解析。

正常退出由 `WorkerGuard` 刷新队列，supervisor 等待 stderr 排空。强制终止、进程崩溃、磁盘故障或持续背压下仍可能丢失尾部诊断日志；它们不承担会话持久化职责。现有 Node 日志存储仍使用其同步写入路径，Rust 的独立文件队列不会等待 Node 完成落盘。

父进程先退出、关闭日志读端时，stderr 的 `BrokenPipe` / `ConnectionReset` / `NotConnected` 被识别为可选日志通道断开：只记录一次 `logging.stderr_closed`，关闭后续 stderr 写入，文件日志继续保存。其他 I/O 错误仍计数并上报 `logging.write_failed`，不会被静默忽略。

桌面端等待 API READY 的上限为 120 秒。API 仅等待 Rust 监听器和小型业务配置就绪，历史会话与恢复不参与启动屏障。Node 的 `runtime.startup_phase` 记录各阶段开始、完成和耗时，便于区分启动慢与 Rust 崩溃。

## 会话冷加载

- Rust 打开数据根时只取得进程锁，不重放所有会话。会话表的全局锁只用于登记加载槽；磁盘读取与 WAL 重放在会话自己的初始化锁下执行。同一会话共享一次加载，不同会话独立加载。历史存储也复用这一机制，避免并发打开同一文件。
- 会话摘要索引首次请求时在后台重建，最多同时加载两个会话。索引完成前 IPC 返回 `loading: true`，Node 异步轮询；不会把未完成的索引当成空列表。列表查询仍需等待索引完整，健康检查和指定会话的读取不等待它。
- API 的通用中间件不再载入全量会话或资源。指定会话先读小型摘要；执行时才加载它的历史工作集，附件按引用加载。列表、归档批处理等确实需要全集的操作单独请求索引。
- 启动后后台恢复以两个并发任务处理会话。交互请求可直接进入目标会话的恢复，不排在整个队列后面；同一会话共享恢复任务，成功后才允许提交新执行。已完成／空闲会话只检查投影和执行状态，不加载整份历史。失败的恢复只阻止该会话的新执行，可以按需重试。
- 背景列表刷新保留读取期间的本地更新，防止旧摘要覆盖新接管的执行。退出时取消排队工作，等待已经开始的恢复落盘后停止 Rust。

## 无恢复快照的会话存储

Agent Loop 的请求上下文、工具定义和执行阶段仅存在于当前进程内，不写入 `loops/*.jsonl`。同进程断线重连与权限/输入等待仍可继续；执行宿主或 Rust 进程重启后，未完成运行进入中断状态，用户继续对话会创建新运行。`loop-receipts/` 只保存请求指纹及运行标识，防止启动确认丢失导致重复执行。

`/agent-loop/events` 仅保留尚未被执行宿主确认的交付队列，事件编码一次后共享字节。Node 处理完事件后通过 `/agent-loop/ack` 批量确认（32 条、64 KiB 或处理时距上次确认达到 250ms），Rust 立即释放该游标之前的 payload。并行工具的确认游标不得越过尚未完成的操作。连接中断后按已处理游标补发未确认事件；已确认事件不支持从零重放，历史展示读取 session/history。32 MiB 限制约束未确认积压，不再约束整次运行的累计输出。权限等待保留执行状态和未处理事件，终态仅用工具结果指纹处理重复提交。

会话 `events-v2/<segment>/log.000000` 按批次依次保存字段差量帧、事件帧和提交帧；提交帧声明截至自身的总帧数，恢复扫描以它为批次边界。系统提示词以内容哈希引用保存一次，提交标记不含会话正文、完整状态或投影。`uiSnapshot` 是内存读取接口。会话列表索引从已提交记录重建，仅驻留内存；不再追加全局 `index/list.000000`。已提交的正文和思考在中断后仍可读取，磁盘确认前的尾部内容不作持久化保证。

上下文压缩只对用户文本、模型回复和上次摘要进行一次模型摘要请求。工具参数、结果、内部思考和附件字节不进入摘要请求；原始历史保留在本会话中，可通过 `context.read` 引用读取。成功后模型输入从系统提示词、摘要和压缩边界之后的新输入/进行中步骤继续，不再回放已封存的工具记录。过滤后的对话仍超过单次摘要预算、历史分页失败或摘要无效时，压缩明确失败，原历史保持可用，不发布不完整摘要。

普通大工具结果先存入历史，再向模型提供最多 16,384 个字符的预览和原文引用；技能指令、分页读取和媒体保持原协议。Node 与 Rust 通过同一请求传递压缩超时预算；checkpoint 对象、当前指针、终态事件和幂等回执经预演校验后一起写入 seal，落盘成功后才发布索引。提交失败、取消或过期会收敛压缩状态；磁盘不可写时保留错误并由恢复流程补写，不能将未落盘状态报告为成功。

旧会话文件和全局索引不迁移、不清理。0.x 旧段格式不再支持读取，升级后旧会话不再打开，也不能用旧版本追加这些会话。旧历史只读，新正式历史追加到 `history/history-v2.000000`；读取先重放旧历史，再应用新记录。文件撤销的修改前内容和上下文压缩摘要继续保留。

事件段关闭并写锚定 checkpoint 后，更早的段会被回收；`runtime-checkpoint.bin` 每次发布后在旁边保留一份同代 `.bak`，主件不可读时回落到副本。checkpoint 主件与副本同时损坏时，被回收的会话无法重建 UI 投影（消息仍可从 history 读取），这是已接受的数据丢失边界。

`runtime-checkpoint.bin` 与 `history/history-index.bin` 是可重建的加速缓存。新写入采用带 SHA-256 校验的 Zstd 压缩格式，仍可读取旧版 JSON 快照；不修改事件日志、历史日志或回执语义。快照在会话锁内捕获一致状态，在锁外压缩并写入临时文件，完成同步后原子发布。同一会话同类快照最多保存一个，周期保存遇到在途任务会跳过，退出保存会等待。历史保存仍按日志增量几何增长的阈值触发，运行时保存仍受 128 次提交和 30 秒间隔约束。格式、兼容性及实测见 [快照压缩说明](../docs/architecture/runtime-checkpoint-compression.md)。

## 会话存储量化与性能基线

`scripts/session-storage-report.ts` 只读遍历 `DATA_ROOT/runtime-sidecar/jsonl/sessions`，把每个字节归入唯一数据族，并按帧标签统计帧数：`events-v2/<segment>/log.000000`、`history/history-v2.000000`、`history/blobs`、`history/history-index.bin`、`runtime-checkpoint.bin`、`snapshots/*.snap`、`list-summary.json` 与其它。`events-v2/<segment>` 里除 `log.000000` 以外的文件（压缩前缀 `blocks.*`）单列为 `events-v2/other`；该族不为零说明该段带有压缩前缀，其已提交帧不进入标签直方图（直方图只覆盖明文尾部的帧），摘要会同时打印实际参与统计的明文日志字节。帧按 `seglog` 的长度前缀读取（`u32` 小端 + payload），只需帧头即可取得 `t`；`event` 帧再按 `k`、`history_object` 再按 `kind` 分组。未提交的尾部不记为帧，但仍占用字节；报告同时给出按 4 KiB 块取整的 `allocatedBytes`，便于与 `du -sh` 对齐口径。

```sh
node --import tsx/esm scripts/session-storage-report.ts
node --import tsx/esm scripts/session-storage-report.ts --out /tmp/session-store.json
node --import tsx/esm scripts/session-storage-report.ts --perf
npx vitest run scripts/session-storage-report.test.ts
```

默认把 JSON 与人类可读摘要写到 stdout，`--out` 改为写文件（摘要仍到 stdout）；`--root` 覆盖数据根（默认 `DATA_ROOT`，即 `~/.synax/v2`），`--top` 调整会话明细条数（默认 20）。遍历只以只读方式打开文件，`--out` 落在被统计目录内会被直接拒绝。

`--perf` 使用内核基准采样方法（`performance.now()` 采样与同一分位数公式）：先把最大会话复制到 `os.tmpdir()` 的临时根，再启动 Rust sidecar 记录 `append_stream` 的 p50/p95/p99 与打开该会话的冷启动耗时，真实存储不会被该进程写入。缺少 Rust 二进制或会话无法加载时只记录错误，报告其余部分照常输出。sessions 目录不存在或为空时返回结构化空结果而不是抛错。

### 维护命令：退休会话与终端作用域

`scripts/session-retirement-cleanup.ts` 复用同一份 `list-summary.json` 行（`row.s/u/h`）与目录体积，按 `session-storage-retirement.ts` 的保守策略列出可回收会话：用户已归档或删除的始终可回收，终态会话需超过 `--retire-days`（默认 14 天），运行中/排队/等待中的一律保留，时间戳不可读也保留。默认 dry run，`--apply` 才删除；`--json` 输出机器可读结果。

`scripts/terminal-scope-compact.ts` 处理终端作用域的历史积压：旧写入会把每次聚焦/缩放都追加成一条 `runtime.terminal`，两个真实作用域曾分别达到 205 MB 与 118 MB，而面板只读最新 50 条。脚本按 `--limit-mb`（默认 20）列出超限的 `terminals:<projectId>`，`--apply` 需同时显式给出 `--confirmed-stopped`（先退出 Synax，sidecar 是唯一写入方），且只把目录重命名为 `<name>.bak-<时间戳>`，字节全部保留、可原样 `mv` 回去。写入侧现在已做同 terminal 去重与 `outputTail` 上限，新增长不再无界。

```sh
node --import tsx/esm scripts/session-retirement-cleanup.ts --top 10
node --import tsx/esm scripts/terminal-scope-compact.ts
npx vitest run scripts/session-retirement-cleanup.test.ts scripts/terminal-scope-compact.test.ts
```
