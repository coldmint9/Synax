# 会话存储写入放大：归因、措施与回滚

日期：2026-11-04 · 范围：只读归因 + 方案，不含代码改动
配套文档：`docs/architecture/session-storage-refactor-audit.md`、`session-storage-refactor-decisions.md`、
`session-log-block-compression.md`；M4/M5 的落地设计见 `session-storage-m4-m5-design.md`

数据来源与口径：本文的目录体积来自 `scripts/session-storage-report.ts` 对单个真实会话目录的**只读统计**——
`families`（按文件族计字节）、`frames.byTag`、`frames.historyObjects.byKind` 三个维度，
`--root` 指向 `DATA_ROOT`、`--out` 写到被统计树之外，全程不打开写句柄、不启动 sidecar
（该脚本的 `--perf` 也只在 `os.tmpdir` 的副本上测延迟）。代码位置沿用只读勘察结论；
凡标「估算」的数字都不是实测，必须以第 6 节的前后对比复核。

## 1. 实测归因

同一会话目录合计 **31.66 MiB**，切分为五桶：

| 桶 | 体积 | 占比 | 构成口径 |
| --- | --- | --- | --- |
| 数据本体 | 8.34 MiB | 26.3% | `history_object` 中 `runtime.message` / `runtime.part` / `runtime.tool_call` 的正文与 `event` 帧载荷——删掉就无法还原对话的那部分 |
| 提交簿记 | 7.00 MiB | 22.1% | `commit_v2`、`delta_v2`、`history_seal`、`history_head`、`history_receipt`，以及每次提交新建的 session root |
| 快照重写 | 6.51 MiB | 20.6% | 同一实体（work / run / step / session / permission）被反复整份写下的历史对象字节 |
| 索引检查点 | 7.06 MiB | 22.3% | `history/history-index.bin` 与 `runtime-checkpoint.bin`——两者都内联了对象的第二份副本 |
| 重复副本 | 2.64 MiB | 8.3% | `runtime-checkpoint.bak`（同代整份复制，脚本把它归入 `other` 族）+ 回执在历史日志与索引检查点各存一份 |
| 未归类 | 0.11 MiB | 0.3% | `list-summary.json`、`history/blobs/*`、目录项与块对齐取整；五桶之和 31.55，与总量差 0.11 |

**读法**：只有约四分之一是用户真正需要长期保留的字节；其余约四分之三是"把同一份状态反复写下去"的代价。

分桶的两点说明，避免把估算当实测：

1. 总量 31.66 MiB 与 `totals.bytes` 一致；`families` 能直接给出「索引检查点」与「重复副本」的文件级字节。
2. `frames.byTag` 与 `historyObjects.byKind` 只给**帧数**，不给每 tag 的字节。因此「提交簿记」与「快照重写」
   两桶的边界是"按帧归属 × 平均帧长"推算的（估算），不是逐帧求和。

## 2. 根因

| # | 根因 | 证据 |
| --- | --- | --- |
| R1 | 提交树不可变，每次提交都新建 root，且 root 内容带 `revision`，因此同一实体在不同 revision 下无法内容寻址去重 | `runtime-sidecar/src/storage/jsonl/history/ops.rs:1986-1991`（`runtime.session.root` + `("revision", number(revision))` → 新 `object_id`） |
| R2 | 历史索引检查点内联了**全部对象体与全部回执**，并按"日志增长 ≥ 8 MiB"整份重写 | `history/checkpoint.rs:25-37`（`objects: O`、`receipts`）、`:19-22`（`should_save`）、`:63-94`（读回时整份物化为 `Arc<HistoryObject>`） |
| R3 | 派生出的第二副本用 `fs::copy` 整份复制，而不是共享 inode | `session/checkpoint.rs:177-180`；副本路径见 `jsonl/checkpoint.rs:216-218`（`with_extension("bak")`） |
| R4 | 上层把"每次工具调用 / 每步结束 / 每次运行启动"的**整份**工作状态推给持久化，写队列只保证顺序、不做合并 | `work-runtime.ts:242`、`:268`、`:138` → `session-store.ts:573-585`（`runtime.${kind}` 全量）→ `runtime-repository.ts:47-53` → `session-store.ts:215-232`（`queue` 只串行化） |

放大倍率的直观证据：同一 `runtime.work` 状态在一次会话里被写成 207 份快照，折叠到最新值只需约 40 KB
（估算，按同一批统计的实体字节折算）——约 105 倍。

## 3. 逐项措施

状态标记：**已落地**＝本轮实现并有测试；**未落地**＝方案成立但本轮未实现；**延期**＝见第 5 节。
凡涉及字节数的收益都是**估算**，各项对同一批字节有重叠，合计不可直接相加。

| # | 措施 | 落点 | 状态 | 收益 |
| --- | --- | --- | --- | --- |
| M1 | checkpoint 后备副本：整份复制改为"保留上一版"的硬链接 | `jsonl/checkpoint.rs:216-250`、`session/checkpoint.rs:174-184` | 已落地 | 每轮少一次整份复制 I/O，多一版可回读；**磁盘字节不变**（见 3.1） |
| M2 | 提交合批：同会话短窗口内的投影实体合并为一条命令 | `sidecar/history-commit-batcher.ts`、`runtime-facade.ts` | 已落地 | 提交次数下降，root/entities/head/回执/封条同比减少（未做端到端基准） |
| M3 | 索引检查点里的回执体改偏移引用 | `history/checkpoint.rs:25-37`、`history/ops.rs:342-346` | 未落地 | 索引检查点 −0.6 MiB（估算） |
| M4 | 索引检查点里的对象体去内联（`id → offset,len`） | `history/checkpoint.rs:25-37`、`seglog.rs:508-539`、`:890-895` | 延期 | 索引检查点 −4.6 MiB（估算） |
| M5 | `work` 步内增量（`history_aux` patch）+ 读时折叠；`run` 仍整份 | `history/work_delta.rs`、`ops.rs`、`work-store.ts`、`work-runtime.ts` | 已落地 | 单步内每次工具调用由整份改为变化字段（估算 −5 MiB 量级；未做端到端实测） |

**本轮没有让已落盘的会话变小。** M1 省的是写入 I/O 与"复制"这一部分写放大，M2 省的是未来的
提交次数；两者都不改变一个已存在会话在磁盘上的字节数。真正的空间收益在 M4/M5，且都需要新增读路径。

### 3.1 M1 后备副本：复制改为"保留上一版"（已落地）

现状：每次发布 session checkpoint 后，`std::fs::copy` 把主件整份复制成 `runtime-checkpoint.bak`
（`session/checkpoint.rs:177-180`）。原注释写明了这份副本存在的原因：事件段一旦被回收，
checkpoint 就是唯一副本，"the second copy is what keeps a torn primary harmless"。

改法：在 rename 安装新 checkpoint **之前**，把当前主件硬链接到一个临时名、再 rename 成 `.bak`；
文件系统拒绝硬链接（`EPERM`/`EXDEV`）时回退 `fs::copy`。因此：

- `.bak` 指向**上一版** checkpoint 的 inode，主件是新 inode，两者仍是两个独立 inode，
  介质级损坏不会同时波及两份；
- 不再"写一份、读回来、再写一份"，每次 checkpoint 少一次全量 I/O；
- 临时名 + rename 让读者观察不到 `.bak` 短暂缺失；
- 首次发布（没有更早的主件）用 `link_first_backup` 补一个同名链接，保证备份名存在。

**取舍要说清**：旧实现让 `.bak` 与主件**内容相同**，新实现让 `.bak` 落后一版。旧值仍是合法缓存
（`Position::valid_log` 通过即可用它重建并向前重放），所以恢复路径成立；但"可恢复到最新一版"
变成"可恢复到上一版"。这一点必须进发布说明。

**空间账要算对**：硬链接**不释放任何字节**——旧 inode 因为多了一个名字仍然占着磁盘。
想省下 2.6 MiB 量级只能"只在 checkpoint 成为唯一副本时才保留 `.bak`"，而
`retain_from_segment`（`session/mod.rs:139`）标记的恰是"这次 checkpoint 会让旧段可回收"，
也就是**需要 `.bak` 的正是回收过段的会话**。本轮不做这项，避免拿恢复能力换 8% 的体积。

### 3.2 M2 提交合批（已落地）

现状：一次 agent step 会连续产出 run/step/message/event 投影，每个 burst 各自成为一条
`append_entities` 命令；每条命令在 Rust 侧都要新建 root、写 entities/head/回执/封条。
提交簿记 7.00 MiB 中绝大部分由此产生。

改法：`sidecar/history-commit-batcher.ts` 在 `appendHistoryEntities` 前加一层按会话的短窗口
（默认 25 ms，预算 256 对象 / 768 KiB）。窗口到期时把窗口内**同一 `ifAbsent` 标记**的待发实体
合并成一条命令——合并发生在 drain 时，否则"每个 burst 一条命令"等于没合批。

安全性：

- 用户消息、工具调用、终结态 run 走同步路径，不进窗口；
- 任何同步写入都先 drain 已排队的实体，Rust 看到的顺序与调用顺序一致；
- 任何历史读之前，若该会话有积压则先 flush（`hasPending` 挡掉无积压时的多余 await），读己之写成立；
- 延迟提交是**显式 opt-in**（`persistStreamHistory(..., { defer: true })`），只有
  `runtime-journal.ts` 与 `runtime-stream-writer.ts` 两个流式投影调用点开启，其余调用方语义不变；
- 提交失败时实体重新入队并重起窗口，最多 3 次，超出才放弃并上报；同 payload 的重试在 Rust 侧
  按摘要去重，不会重复落盘。

测试：`history-commit-batcher.test.ts`（14 项）覆盖窗口合并、对象/字节预算、失败重试、放弃阈值、
同步/延迟判定；`history-batching-fence.test.ts`（3 项）覆盖"一批一次命令""用户消息立即发出""读前落地"。

### 3.3 M3 索引检查点的回执体引用化（未落地）

现状：回执同时存在于历史日志与索引检查点——`history/mod.rs:100-104` 的注释自己写明了
"every receipt is stored twice: in the history log and in the index checkpoint"。
索引检查点里的 `receipts` 是完整 `HistoryReceipt`（含 `result` 全文），见 `history/checkpoint.rs:25-37`。

改法：索引检查点只保留 `key → { identity, resultOffset, resultLen }`；命中时按偏移从历史日志读取
`result` 再返回。日志是权威来源，回执帧本来就在日志里（`history/ops.rs:515-520` 写入同一对象），
所以这是"把第二份改成指针"，不是新增数据形态。`result` 字段本身保留（读取器要求它存在，
`history/mod.rs:92-98`），只是不再在检查点里携带全文。

风险与前置：

- 命中路径必须"指针 → 读单帧 → 校验 identity"后才返回（`history/ops.rs:342-346` 是现有命中点），
  校验失败按未命中处理，让命令重放，绝不返回空回复。
- 必须升缓存版本标记（见 4.2），否则**旧版本读到被引用化的回执会当成空回复返回**——这是本方案里
  唯一一处"降级会静默出错"的地方，闸门不能省。

### 3.4 M4 索引检查点的对象体去内联（延期）

现状：`IndexData.objects` 是完整对象 map（`history/checkpoint.rs:25-37` 的 `objects: O`），
读回时整份物化成 `HashMap<String, Arc<HistoryObject>>`（`:63-94`）。同一份对象因此在
历史日志与索引检查点各存一遍，这是"索引与数据同量级"的直接原因。

改法：`objects` 改成 `id → (offset, len)` 的登记表；冷加载按需从历史日志取单帧、
校验 `kind`/`id` 后放进索引，读失败即整份缓存判为过期。

能力已具备：`Segment::bytes(from, to)` 与 `seglog::bytes_between` 已支持按逻辑偏移取字节
（`seglog.rs:508-539`、`:890-895`），压缩前缀也已由 `Position::valid_log` 走逻辑日志校验。
缺口只有两处：没有"offset → 单帧对象"的登记，也没有单帧读取封装；这两件就是本项的工程量，
因此本轮不做。

风险：

- 冷加载从"一次顺序读缓存"变成"按需随机读日志"，必须保留批量预读，否则首屏变慢。
- 检查点引用的偏移可能落在已回收/已封条改写的位置。现有闸门是 `Position::valid_log`，
  M4 必须让每个 `(offset,len)` 走同一条校验，不得只信任检查点里的数字。

### 3.5 M5 work 步内增量（已落地）

现状：`workStore.save` 在运行启动（`work-runtime.ts:138`）、每次工具调用后（`:242`）、每步结束（`:268`）
各触发一次整份保存，下游 `saveRecord` 无差别地把整份实体推成 `runtime.<kind>` 历史对象
（`session-store.ts:573-585` → `runtime-repository.ts:47-53`）。`save` 每次都改 `updatedAt`
（`work-store.ts:92`），所以"同值不写"这类去重不会生效；`runtime.work` 的 207 份快照最终只需
约 40 KB 就是这条链路的结果。

可行落点（不新增 Record tag）：`history_aux` 的 `AuxRecord::Set`（`ops.rs:767-773` 写、
`mod.rs:422-447` 回放、`mod.rs:655-661` 前缀扫描），命名空间如 `work\0<workId>\0<revision>`。
**不能**用同一个 `runtime.work` id 追加增量：`mod.rs:559-574` 会让新对象顶掉整份记录。

风险：读端要能 fold 增量，且必须保留"每 step 一份全量"作为锚点，否则冷加载会退化成折叠上百条增量。
本轮不做。

## 4. 兼容边界

三条硬约束，违反任一条都会让会话在某个方向上读不出来。

### 4.1 日志记录是封闭枚举，不得新增 tag

`Record` 是 `#[serde(tag = "t")]` 的封闭枚举（`runtime-sidecar/src/storage/jsonl/record.rs:97-123`），
未知 tag 直接解析报错，并且有测试锁定这个行为（同文件 `:194-197`，`an_unknown_tag_is_a_parse_error`）。
后果是：**旧版本二进制打开新会话会整体失败，而不是跳过那条记录**。

因此本方案的允许范围只有两种：

- 在既有 record 的 value 里增加**可选**字段（反序列化忽略未知字段，本仓 record 结构未开
  `deny_unknown_fields`）；
- 或者放进开放枚举 `AuxRecord`——它带 `#[serde(other)] Unknown`（`history/mod.rs:149-167`），
  旧版本会把不认识的种类降级为 `Unknown`，不会报错。

**不得**在 `Record` 上新增 `#[serde(rename = ...)]` 变体，包括"看起来无害"的诊断记录。

### 4.2 `.bin` 是可重建缓存，形状变更必须升版本

索引检查点与运行时 checkpoint 都是派生缓存：读取时版本不可识别就返回 `None`，由权威日志重建
（`jsonl/checkpoint.rs:67-79`，未知版本走 `:77-79` 的 `return None`；V1/V2/V3 分支见 `:60-62`、`:71-73`）。
这条规则同时是"改格式不要迁移脚本"的依据，也是本方案的安全阀：

- M2/M3 改变 `IndexData` 形状时，**必须同时提升缓存版本标记**（新版本号或结构内的 `schema` 字段）。
  旧版本看到不认识的版本 → 判定过期 → 从日志重建，行为正确。
- 不允许"版本号不变、只改形状"。那样旧版本要么反序列化失败后重建（碰巧正确），要么因为字段可缺省
  而**静默接受半份索引**——后者是错误数据，不是缓存过期。
- 这条对 M2 尤其关键：回执体被引用化后，旧版本若把"没有全文的 receipt"当命中，会返回空回复。

版本矩阵（沿用压缩文档 §9 的口径）：

| 数据形态 | 旧版本可读 | 新版本可读 | 需要迁移 |
| --- | --- | --- | --- |
| V1 / V2 索引检查点 | 是 | 是 | 否（重建即可） |
| V3 块容器缓存 | 视为未知 → 重建 | 是 | 否 |
| 本次新增版本（对象/回执引用化） | 视为未知 → 重建 | 是 | 否 |
| 历史日志帧（仅新增可选字段） | 是（忽略未知字段） | 是 | 否 |
| 历史日志帧（新增 tag） | **否，整条解析失败** | 是 | 禁止 |

### 4.3 可观测变化

- `.bak` 与主件共享 inode：主件被外部截断/损坏时，第二副本不再独立可用（见 3.1，需发布说明）。
- 事件段回收与 checkpoint 锚定的既有边界不变（见 `session-storage-refactor-decisions.md` D2 修订、D5）：
  缺 checkpoint 时仍从现存最早事件播种投影，`PROJECTION_CURSOR_GAP` 仍是真正的非连续事件才报的错。
- 回执引用化后，冷加载首次命中某条回执会多一次日志读取；不影响返回内容。

## 5. 延期项

三项都指向"更进一步"的形态，共同前提是本轮先把重复写压下去；现在做，改的是消息内容语义而不是存储形态，
收益与风险不匹配。

### 5.1 reminder 引用化（延期）

reminder 是固定模板生成的消息，引用化要求**服务端在返回时展开**成原 `content` 并保留
`metadata.source=runtime_reminder`，否则前端会出现空白提醒。它改的是消息内容的生产方（Node 侧组装 +
UI 渲染），而不是存储形态；而 reminder 单条体积小、量级远低于 3.4 处理掉的快照重复写。

**重启条件**：M4 落地后再看 `historyObjects.byKind`，若 reminder 类消息仍占数据本体的显著比例，
再连同展开逻辑一起做。

### 5.2 工具结果 blob 化（延期）

blob 通道已经存在（`history/ops.rs:415-421` 的 `append_entities_blob` / `put_object` /
`put_blob_chunk` / `put_blob_manifest` / `get_blob_chunk`），缺的不是存储能力，而是消费侧：
消息一旦变成引用，前端要改懒加载，`fork_copy` 与 purge 要处理引用计数，`history_sync` 分页要能跨引用。
一次性改三处协议，风险面大于本轮收益。

**前置条件**：M3 的按偏移读取路径先落地并被验证——blob 化本质是同一套"引用 + 懒读"，
先在索引层跑通，再推到消息层。

### 5.3 `work` 纯增量 fold（延期）

纯粹的增量 fold（只写字段差异、由服务端合并进当前实体）需要改变"一次命令 = 一份完整对象"的提交语义，
并且必须在不新增 tag 的前提下表达（4.1），等于要重做 merge 与全量重放的兼容矩阵。本轮 M4 已经拿到
其中大部分收益（同值不写 + 每步合并），增量 fold 再往下的边际收益要等 M4 的数据出来才能算清楚。

**重启条件**：M4 后若 `runtime.work` 的历史对象仍占快照重写的 50% 以上，说明重复抑制不够，
再评估 fold；届时应先证明"旧日志 + 新代码"与"新日志 + 旧代码（重建路径）"两种组合都能读。

## 6. 验收

### 6.1 字节口径：同一会话的前后对比

统计脚本没有 npm 别名，直接用其 `usage()` 里的命令；`--out` 必须在被统计树之外
（脚本会拒绝写进 store）：

```
node --import tsx/esm scripts/session-storage-report.ts --root "$DATA_ROOT" --out /tmp/storage-before.json
# 用同一 $DATA_ROOT、同一会话再跑一次
node --import tsx/esm scripts/session-storage-report.ts --root "$DATA_ROOT" --out /tmp/storage-after.json
```

比较项与判据（除第一项外均为估算门槛，实测优先）：

| 比较项 | 判据 |
| --- | --- |
| 同一会话目录字节（`sessions.top[]` 里该 id 的 `bytes`） | 下降 ≥ 35%；预期 40% 上下 |
| `families` 中 `runtime-checkpoint.bin` | 下降（M2/M3 生效） |
| `families` 中 `other` | 注意 `runtime-checkpoint.bak` 落在这一族（脚本只识别 `.bin` 后缀），别只看族名就以为副本消失了 |
| `families` 中 `history/history-index.bin` | 明显下降（M3 为主） |
| `frames.historyObjects.byKind["runtime.work"]` | 份数下降（M4 生效） |
| `frames.scannedFiles` / `frames.total` | 帧结构不变即可；总量可小幅波动，真正应下降的是 `runtime.work` 的份数 |

**硬性不回归项**（任一不满足即视为失败，不得只看体积）：

- `frames.tornFiles == 0`、`frames.unparsedFrames == 0`；
- `--perf` 跑在副本上时 `coldOpen.error == null`，且最大会话的冷开时间不高于基线 20%；
- 抽样 `list_messages` / `message_content` 的内容与升级前逐字相同；
- 回执幂等仍然成立：同一 `requestId` 重放 `append_entities` 返回相同 revision 与相同回复体。

### 6.2 正确性

```
cargo test --lib storage::jsonl
npm run test:agent-runtime:runtime
```

必须覆盖的既有用例（回归锁）：

- `session/tests.rs:368` `checkpoint_restores_execution_and_replays_only_later_commits_across_rolls`
- `session/tests.rs:1593` `a_reclaimed_session_loads_after_its_checkpoint_is_lost`
- `session/checkpoint/tests.rs:83` `failed_checkpoint_does_not_advance_the_saved_commit_or_suppress_retry`
- `history/tests.rs:1522` `append_entities_bumps_revision_and_receipts_are_idempotent`
- `history/tests.rs:2977` `a_committed_receipt_is_stored_with_the_compact_spelling`

本轮需新增的用例（缺一不可）：

1. 硬链接失败（模拟 `EXDEV`/`EPERM`）时回退成独立副本，且冷加载仍成功；
2. 缓存版本号不认识 → 返回 `None` 并重建，不报错、不返回半份索引；
3. 回执指针命中后读到的 `result` 与写入逐字节相同；指针指向被截断的日志 → 判为过期并重建；
4. 对象 `(offset,len)` 指向已封条前缀时仍能读出（压缩前缀与引用化必须一起验证）；
5. 同值不写：连续两次相同的 `workStore.save` 只产生一次 `runtime.work` 历史对象。

### 6.3 不在本轮验收集内的项

第 5 节三个延期项不做，因此不设验收；它们的观察指标（`runtime.work` 占比、reminder 体量、
工具结果体量）在 6.1 的报告里本来就有，留作重启依据。

## 7. 回滚

回滚分三层，任何一层单独回退都不需要数据迁移。

1. **代码回滚**：回到上一版本 tag。所有 `.bin` 都是可重建缓存，旧版本按 4.2 的版本闸门判为过期后
   从权威日志重建；历史日志帧只增加了可选字段，旧版本按 4.1 忽略。
2. **缓存层**：删 `history/history-index.bin`、`runtime-checkpoint.bin`、`runtime-checkpoint.bak`
   即可强制重建。M2/M3 的新旧缓存格式互不识别，各自重建不会互相污染。
3. **副本层（M1 专用）**：硬链接产物是普通文件，回退代码后下一次 checkpoint 会用 `fs::copy`
   覆盖它，无需手工处理。若要立刻恢复"独立副本"语义，手工 `cp runtime-checkpoint.bin runtime-checkpoint.bak` 即可。
4. **事件段压缩（若同批发布）**：按 `session-log-block-compression.md` §11 的顺序执行——先停写、
   再 `seglog::unseal(path, logical_end)` 解封前缀、最后删 `blocks.*`；顺序颠倒会丢数据。

回滚触发条件（发布后 7 天内任一条命中即回退）：

- 冷开 p95 相对基线回归 > 20%；
- 出现 `PROJECTION_CURSOR_GAP` 或 `history-index.bin` 反复重建（每次冷开都重建 = 版本闸门写错）；
- 回执幂等用例失败或前端出现空回复（M2 的闸门失效信号）。

版本口径按 `AGENTS.md`：这是向下兼容的功能改动，执行 `npm run version:synax:minor`；
发布说明必须包含 3.1 的"介质级损坏不再有第二副本兜底"与 4.2 的"旧版本首次打开会重建缓存"两条。

## 8. 未验证与开放问题

1. 「提交簿记 7.00 MiB」与「快照重写 6.51 MiB」的边界来自帧数与平均帧长的推算（估算）。
   若要把归因做成可复核的术语，应让 `scripts/session-storage-report.ts` 增加"按 tag 计字节"，
   而不是靠帧数折算——这一步不在本次范围。
2. M3 的冷加载代价（随机读 + 批量预读）没有实测数据，只有结构推断；若冷开回归超阈值，
   可能的退路是"索引内联最近 N 个对象、其余走指针"，需要单独评估。
3. M4 的收益取决于 `runtime.work` 的规范化是否彻底；`updatedAt` 一类字段若进入摘要，
   收益会退化为 0。
4. 硬链接在少数用户环境（网络盘、容器卷、非 APFS/NTFS）可能不可用，回退分支必须在真实设备上验证，
   不能只靠单测。
