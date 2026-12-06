# M4 / M5 设计：索引检查点去内联 与 work 增量写入

日期：2026-11-04 · 范围：只读勘察 + 设计，不含代码改动
父文档：`docs/architecture/session-storage-write-amplification.md`（§3.4 M4、§3.5 M5、§4 兼容边界、§6 验收、§7 回滚）
决策记录：`docs/architecture/session-storage-refactor-decisions.md`（D4/D6/D7）

本文只回答两件事：

1. **M4**：`IndexData.objects` 从"内联对象体"改成"`(offset,len)` 指针"后，单帧读怎么接、哪些调用点从内存读变成随机读、如何不劣化冷开与首屏。
2. **M5**：`work` 快照写增量，落在 `history_aux` 上、**不新增 `Record` tag** 的写入/读取接口。

两处结论都按"最小风险"取：M4 采用**可见集内联 + 其余指针**（不是全量指针）；M5 采用**锚点不变 + 单条累积增量**（不是"每字段一条 delta 日志"）。

---

## 0. 结论摘要

| 项 | 决定 |
| --- | --- |
| 磁盘表示 | `IndexData.objects: HashMap<String, StoredObject>`；`StoredObject` 是**带 tag 的枚举** `{"at":"inline", ...}` / `{"at":"body","o":<u64>,"n":<u32>}` |
| 内存表示 | `HistoryObject` **一个字段都不加**；新增旁表 `bodies: HashMap<String, Body>`；`SessionIndex::object(id)` 形态不变，全部调用点收敛到 `object(id)` / `has(id)` |
| 内联范围 | 只内联 `order` 里出现过的对象（= 可见集，首屏与提示词路径唯一输入），其余全走指针 |
| 缓存版本 | 新容器版本 `VERSION_POINTERS = 4` + `Snapshot.schema = 2`；**只认 4**，V1/V2/V3 一律 `None` → 全量重建 |
| 指针有效性 | `(逻辑偏移, 帧载荷长度)`；校验 = 长度匹配 + `Record::HistoryObject` 可解析 + `object_id == key`；完整 sha256 只在 `verify` |
| 失效规则 | `seal`/`unseal` 字节等价 ⇒ 指针继续有效；**任何重写记录体的路径必须先删 `history-index.bin`**；`Position::valid_log` 仍是第一道闸门 |
| 冷加载 | 可见集内联 ⇒ 冷开零新增随机读；延迟读走"按偏移排序 → 连续段合并 → 每段一次 `bytes_between`" |
| M5 写 | 新命令 `work_delta` → `AuxRecord::Set("work\0<id>", patch)`；一次提交一个帧，不建 root / entities / head |
| M5 读 | `list_work`、`history_updates`、`history_sync` 三处序列化 `runtime.work` 前统一 `fold_work()` |
| Record tag | **不新增任何 tag**（`Record` 是封闭枚举，未知 tag 直接解析报错）；新增的只有 aux key（开放枚举）与命令名 |
| 可中止 | 6 条可中止条件（§2.14），任何一条命中就停在 C3/C4，回到"只去内联回执与 root"的局部优化 |

---

## 1. 现状（带位置）

### 1.1 检查点里对象体被内联了两份

| 事实 | 位置 |
| --- | --- |
| `IndexData.objects: O`（泛型，写全量对象；`receipts` 同） | `runtime-sidecar/src/storage/jsonl/history/checkpoint.rs:24-42` |
| 保存时把每个 `Arc<HistoryObject>` 展开成完整对象 | `history/checkpoint.rs:201-205` |
| 读回时整份物化成 `HashMap<String, Arc<HistoryObject>>` | `history/checkpoint.rs:71-75` |
| `order` 在检查点里只存 `key → object_id`（磁盘上本来就已经是引用） | `history/checkpoint.rs:181-185` |
| `step_text` 不入检查点，读回时派生 | `history/checkpoint.rs:84-88`、`history/mod.rs:199-200` |
| 整份序列化 → 一份 `Vec<u8>` payload | `jsonl/checkpoint.rs:139-144` |
| >1 MiB 走块容器 V3，否则走 V2 zstd 头（**两条分支**） | `jsonl/checkpoint.rs:158-192` |
| 读回时 V3 先整流解码成 `Vec<u8>` 再 `from_slice` | `jsonl/checkpoint.rs:72-74`、`:114-128` |
| 自动保存节流：日志增长 ≥ max(8 MiB, 上次 offset) 才重写整份 | `history/checkpoint.rs:19-22` |

### 1.2 读路径分两类（这是 M4 的核心依据）

**只经 `order` / `step_text` / `identity`（首屏 + 提示词路径）：**

| 调用 | 位置 | 取体方式 |
| --- | --- | --- |
| `list_*`（含 `list_messages`/`list_work`） | `history/ops.rs:1662-1790`（取体 1740-1744） | `index.order` |
| `context_prompt`（模型请求） | `history/context.rs:383-467` | `birth_order` → `identity` → `order` |
| `context_messages` | `history/context.rs:469-546` | 同上 |
| `message_content` | `history/sync.rs:70-105` | `identity` → `order` |
| `context_read`（step/part 切片） | `history/context.rs:216-380` | `identity` → `order` / `step_text` |

**按对象 id 直接取体（会变成随机读）：** `history/context.rs:133`、`:193`、`:271`、`:625`、`:662`、`:948`；`history/sync.rs:475`；`history/ops.rs:107`、`:564`、`:578`、`:1322`、`:1444`、`:1487`、`:1983`、`:2030`、`:2073`、`:2112`；`history/fork_copy.rs:372`；`history/mod.rs:315`、`:383`、`:390`、`:451`。

### 1.3 日志坐标系与压缩

- 帧 = `u32` LE 长度 + payload，`HEADER_BYTES = 4`（`jsonl/seglog.rs:52`、`jsonl/file.rs:173-201`）；`AppendFile::len()` 是**逻辑**长度（`jsonl/file.rs:124`）。
- 逻辑偏移在压缩前后一致：seal 把明文前缀折叠成块，`blocks` 里存的是**同一份长度前缀字节**，所以 `blocks` 与 tail 同处一个偏移坐标系（`jsonl/seglog.rs:699-786`，关键注释在 `:734` 附近）。
- 按逻辑偏移取字节的现成原语：`Segment::bytes(from,to)`（`jsonl/seglog.rs:508-539`）、`seglog::bytes_between`（`:890-895`）；压缩块按 1 MiB 切（`HISTORY` policy，`jsonl/blocklog.rs:71-76`），`Reader::range` 每块只解一次（`jsonl/blocklog.rs:706-740`）。
- `seglog::frame_at`（`jsonl/seglog.rs:76-93`）读的是**物理明文文件**，不能用于指针。

### 1.4 work 快照现状

| 事实 | 位置 |
| --- | --- |
| `workStore.save` 每次都改 `updatedAt` | `services/local-node/modules/agent-runtime/work-store.ts:91-93` |
| 运行启动 / 每次工具调用后 / 每步结束各存一次 | `work-runtime.ts:138`、`:242`、`:268`（另见 `:47/79/154/198/349/413/443`） |
| `saveRecord` 无差别地把整份实体推成 `runtime.<kind>` | `session-store.ts:573-585` |
| → `persistEntity` → `appendHistoryPayload` → `append_entities` | `sidecar/runtime-repository.ts:47-53`、`sidecar/history-upload.ts:6-30` |
| 每次 append 都建新对象 + 新 session root + `history_entities` + head（R1 不可去重） | `history/ops.rs:1907-2025`（root 值含 `revision`：`:1986-1991`） |
| 冷开时 work 从历史读回 | `session-store.ts:291-360`（`:331` 走 `list_work`）、`session-store.ts:103-120` |
| 实时 UI 读的是 Node 内存里的 workStore，历史只负责持久化/冷开 | `session-store.ts:1247-1293` |

---

## 2. M4：索引检查点去内联

### 2.1 不变量（先定，后改）

1. **`HistoryObject` 不变**：`object_id` 恒等于 `sha256([kind, value, refs])`（`history/ops.rs:596-613`、`history/ops.rs:1991-1993`）。这是 `verify`（`ops.rs:2030-2040`）和 `context_current`（`context.rs:662-676`）在依赖的东西，M4 不得引入"体与 id 不一致"的对象。
2. **写入侧内存模型不变**：进程内 `objects` 仍是完整 map（写者只看自己写过的对象），M4 只改**检查点写出去/读回来**的形态。
3. **读路径不新增"读一次就报错"的分支**：指针读失败 = 整份索引缓存过期（从 0 重放），不是单条 miss。
4. **不新增 `Record` tag**（`record.rs:97-123`；`record.rs:194-197` 已锁死未知 tag 报错）。

### 2.2 表示变化：带 tag 的枚举，不是 `HistoryObject` 的可选字段

**磁盘（`history/checkpoint.rs:24-42` 的 `objects: O`）：**

```rust
/// 索引检查点里的一个对象槽位。
#[derive(Serialize, Deserialize)]
#[serde(tag = "at", rename_all = "snake_case")]
enum StoredObject {
    /// 完整对象体；字段与 V1/V2/V3 里的形状逐字相同。
    Inline(Box<HistoryObject>),
    /// HISTORY_FILE 中该记录帧的 (逻辑偏移, 载荷长度)。
    Body { o: u64, n: u32 },
}
```

理由（为什么不选"可选字段"）：

- 可选字段方案（`HistoryObject { body: Option<Value>, ... }`）会让"体在内/在外"渗透到 `HistoryObject` 的每一个使用者与每一次内容寻址计算，且 `verify`/`context_current` 的摘要语义会变模糊。
- 显式 tag 让坏档**确定性地**被判为过期：`{"at":"body"}` 缺 `o`/`n` 时 serde 直接报错 → `read` 返回 `None`，而不是"碰巧重建"。
- `Box` 让枚举大小由 8 字节指针决定，`HashMap` 条目不会被 `HistoryObject` 撑大。

**内存（`history/mod.rs:185-217`）：**

```rust
pub struct SessionIndex {
    /// 已物化的对象体（写入侧：全部；冷开：只有可见集）。
    pub objects: HashMap<String, Arc<HistoryObject>>,
    /// 每个对象的日志位置（与 objects 同 id 域；冷开时是完整登记表）。
    pub bodies: HashMap<String, Body>,
    /// 冷开时的延迟读入口（写入侧为 None；clone 共享同一个 Arc）。
    pub reader: Option<Arc<BodyReader>>,
    ... // 其余字段不变
}
```

调用形态**不变**：`index.object(id)`（`history/mod.rs:645-647`）签名保持 `Option<Arc<HistoryObject>>`，内部改为

```rust
pub fn object(&self, id: &str) -> Option<Arc<HistoryObject>> {
    self.objects.get(id).cloned().or_else(|| self.reader.as_ref()?.load(id, self.bodies.get(id)?))
}
/// 只判存在、不取体（新增；替代"为校验而读体"的调用点）。
pub fn has(&self, id: &str) -> bool { self.objects.contains_key(id) || self.bodies.contains_key(id) }
```

`clone_index`（`history/mod.rs:244-266`）多复制两个字段（`bodies` 的 `HashMap` 克隆沿用现有 `im` 之外的普通 HashMap 语义；若成本敏感可与 `objects` 一起改成 `Arc`，见 §2.12 C3 注）。

### 2.3 决策：可见集内联 + 其余指针（与父文档字面写法的差异）

| 方案 | 检查点体积 | 冷开新增随机读 | 风险 |
| --- | --- | --- | --- |
| A 全指针（父文档 §3.4 字面写法） | 最小 | 可见集 N 条，跨全日志 → 几乎整份日志解码 | 高：首屏随机读不可控 |
| **B 可见集内联 + 其余指针（选它）** | 中（估算 25–35% 残留） | **0** | 低：首屏/提示词路径与今天逐字等价 |
| C 全指针 + 顺序追赶 | 最小 | 一次全量顺序扫描 | 中：等于把"读缓存"换成"读日志"，抵消收益 |

选 B 的依据是 §1.2：**首屏与提示词路径只读 `order`**，而体积真正大的是 `objects` 里"不是最新版本"的历史（父文档 §1 的"快照重写 6.51 MiB"+"提交簿记"里的 session root 链），这正是被指针化的部分。

推论（写进验收）：M4 的收益口径不是"`objects` 全变指针"，而是"**检查点里不再保存任何非可见对象体**"。

### 2.4 指针的登记：只有两个产生点

指针 = `Body { offset: u64, len: u32 }`，`offset` 是帧头起始的**逻辑**偏移，`len` 是 payload 长度（帧总长 = `4 + len`）。

1. **追加时**（`history/ops.rs:2251-2313` `commit`）：`let before = self.state.file.len();`（`:2276`）之后逐帧 append（`:2277-2281`）。改为先算偏移再 append：

   ```rust
   let mut offset = self.state.file.len();
   let mut bodies = Vec::with_capacity(frames.len());
   for frame in &frames {
       bodies.push(Body { offset, len: frame.len() as u32 });
       self.state.file.append(frame)?;
       offset += HEADER_BYTES as u64 + frame.len() as u64;
   }
   ```
   然后 `index.apply_at(record, &mut lookup, bodies[i].clone())`（`apply` 保持原签名，`apply_at` 是新增入口）。注意 `frames` 末尾多一条 `HistorySeal`（`ops.rs:2262-2267`），索引与 `records` 按下标对齐，密封帧的指针丢弃。

2. **重放时**（`history/mod.rs:819-844` `replay_into`）：闭包已经拿到 `(offset, bytes)`（`:826-841`），把 `Body { offset, len: bytes.len() }` 一并交给 `apply_at`。这样"从 0 重放得到的索引"也带完整偏移表，`prepare` 才能写出指针。

`prepare`（`history/checkpoint.rs:151-229`）改为按"是否可见"分流：

```rust
let visible: HashSet<&str> = index.order.values().map(|o| o.object_id.as_str()).collect();
// 注意：staged 但尚未 commit 的对象没有 body → 兜底 inline（计数器 +1，本不应发生）
```

`AuxRecord::Gc`（`history/mod.rs:451-462`）同时从 `bodies` 删除；否则 `prepare` 会写出指向已被判定不可达对象的槽位。

### 2.5 单帧读怎么接

新增 `runtime-sidecar/src/storage/jsonl/history/bodies.rs`（单一职责：指针 → 对象体 + 预读 + 预算）：

```rust
pub struct BodyReader {
    path: PathBuf,                     // history/history-v2.000000
    segment: Mutex<Option<Segment>>,   // 复用；logical_len/anchor 变化时重开
    loaded: Mutex<Loaded>,             // id -> Arc<HistoryObject>，按字节预算淘汰
    reads: AtomicU64, bytes: AtomicU64,  // 观测
}
impl BodyReader {
    pub fn load(&self, id: &str, body: &Body) -> Option<Arc<HistoryObject>>;
    pub fn prefetch(&self, wanted: &HashMap<String, Body>);   // §2.10
}
```

`load` 的校验顺序（**只读一次，四道闸门**）：

1. `Segment::open_readonly_from(path, end)`（`jsonl/seglog.rs:259-265`）→ `bytes(offset, offset+4+len)`（`:508-539`）；前缀命中时由 `Reader::range`（`blocklog.rs:706-740`）解 1 MiB 块。
2. 帧头 `u32` LE 必须 == `len`（长度自洽；torn 帧立刻暴露）。
3. `serde_json::from_slice::<Record>` 必须是 `Record::HistoryObject`（`record.rs:111-112`）——**tag 校验顺带保证不会误读成别的记录**。
4. `object.object_id == id`（内容地址绑定；字符串比较，不做 sha256，重算留给 `verify`）。

任何一步失败：**冷开期**（`HistorySession::open`，`history/mod.rs:714-733`）直接放弃整份检查点 → `(SessionIndex::empty, 0)` 全量重放（与今天"检查点不可用"完全同一条路径）；**在线期**返回 `ObjectMissing`，并把 `bodies_invalid` 计数 +1（不 panic、不返回空值）。

### 2.6 调用点改造清单

`P1` = 改为 `object()`/`has()`（语义不变）；`P2` = 新增/使用 `prefetch`；`P3` = 改为 `has()`（去掉了无意义的读体）；`P4` = 管理型全量遍历（用顺序扫描）。

| # | 位置 | 现状 | 改法 | 影响 |
| --- | --- | --- | --- | --- |
| 1 | `history/ops.rs:107` | `objects.get(id)`（`object_value_chunk`，UI 懒加载大正文） | `index.object(id)` + 单帧读 | 新随机读 ×1/次调用（已是最小粒度） |
| 2 | `history/ops.rs:564` | `read_object` 先查 work 索引再回落 | 改为 `index.object(id)` | 新随机读（调用方见 3-7） |
| 3 | `history/ops.rs:606-608` | 为校验 refs **读每个 body** | `index.has(r)` | **减少**一次/ref 的读体（含每次 append 的 previous root） |
| 4 | `history/ops.rs:1322-1323` | `objects.clone()` + `lookup` | `let ids = index.bodies.clone();` + `|id| index.object(id)` 的等价闭包 | 回滚/切头时新随机读，走 P2 |
| 5 | `history/ops.rs:1444-1445` | `pin` 读体只为判存在 | `index.has()` | 减少 |
| 6 | `history/ops.rs:1487`、`:1499-1509`、`:1521` | `fork` 走一遍源图 | `index.object()` + P2 预读 | 冷操作，新随机读 |
| 7 | `history/ops.rs:1983` | 每次 append 读 previous root 体 | `index.has(previous)` | **关键**：不然每次 append 多一次块解码 |
| 8 | `history/ops.rs:2030`、`:2038`、`:2051` | `verify` 遍历 `state.index.objects` | 遍历 `bodies` 键 + `object()`；批量顺序扫描 | 管理命令，新随机读（可控） |
| 9 | `history/ops.rs:2073-2074` | `rebuild_index` | 同 #4 | 冷操作 |
| 10 | `history/ops.rs:2112`、`:2118`、`:2127` | `gc` 可达性遍历 + 键集合 | `object()` + `bodies.keys()` | 冷操作 |
| 11 | `history/context.rs:133` | `objects.get(id)`（hint 展开） | `object()` | 新随机读 ≤16/次 |
| 12 | `history/context.rs:193` | `history_updates` 变更项 | `object()` + P2 预读（整页 128 项一次批量） | **首屏外的分页**，新随机读 |
| 13 | `history/context.rs:271`、`:625`、`:662`、`:948` | 经 `read_object` | 已在 `object()` 后面，行为不变 | 新随机读（`context_current` 1-2 次） |
| 14 | `history/sync.rs:475` | `history_sync` 变更项 | `object()` + P2 | 新随机读（分页内批量） |
| 15 | `history/fork_copy.rs:372`、`:427-437` | 遍历**全部**对象的 id 重映射 | 顺序扫描一遍 + 建映射；超阈值拒绝启动 | 冷操作，成本与日志同阶（需在验收里测） |
| 16 | `history/mod.rs:315-320` | `HistoryEntities` 折叠时按 change 取体 | `self.object()`（`&mut self` 内不能借用 → 先取 `Arc<BodyReader>` 再查） | tail 重放期偶发随机读 |
| 17 | `history/mod.rs:383`、`:390` | `RebuildHead`/`TruncateHead` → `objects.clone()` | `bodies.clone()` + `object()` | 回滚记录在 tail 里时新随机读 |
| 18 | `history/mod.rs:451-462` | `Gc` 从 `objects` 删 | 同时删 `bodies` | 必须，否则写出悬空槽位 |
| 19 | `history/checkpoint.rs:71-79` | 整份物化 | 按 `StoredObject` 分流；可见集物化，其余登记 | 冷开 |
| 20 | `history/checkpoint.rs:201-205` | 整份内联 | 可见集 `Inline`，其余 `Body` | 保存 |
| 21 | `history/mod.rs:846-849` | `apply_record` 无偏移 | `apply_record_at(index, record, body)` | 重放 |
| 22 | `history/tests.rs:1182-1197` | 断言 `objects` 指针共享/长度 | 随 `objects` 语义调整 | 测试 |

注：`aux`/`blobs`/`metadata_*`（`history/mod.rs:212-216`）本来就在检查点里且体量小，不受影响；`receipts` 的内联问题属父文档 M3，不在本文范围。

### 2.7 缓存版本与回退

**版本决策（两条，缺一不可）：**

1. 容器版本：新增 `blocklog::cache::VERSION_POINTERS = 4`（`jsonl/blocklog.rs:802-808`），配 `encode_file_versioned(raw, policy, version)` / `decode_versioned(bytes, version)`。`session` 检查点继续用 `VERSION = 3`（`session/checkpoint.rs:96`、`:180`），**互不牵连**。
2. 载荷版本：`Snapshot` 增加 `schema: u32`，本版 = `2`（`history/checkpoint.rs:44-50`）。作用是覆盖"小会话"：≤1 MiB 时今天走的是 V2 zstd 头（`jsonl/checkpoint.rs:158-192`），容器版本字节表达不了 `IndexData` 形状，必须有载荷内版本。

**读取闸门（`history/checkpoint.rs:52-59` 之前）：**

```rust
let saved: Snapshot<...> = checkpoint::read_exact_version(&directory.join(FILE), VERSION_POINTERS)?; // 只认 4
if saved.schema != 2 { return None; }
if saved.session_id != id || saved.index.head.session_id != id { return None; }
if !saved.position.valid_log(&directory.join(HISTORY_FILE)) { return None; }   // 现有闸门，保留
```

**旧 V3 快照怎么读**：**不读**。新二进制对 `history-index.bin` 只接受"容器版本 4 且 `schema == 2`"；V1/V2/V3、4+其他 schema、容器校验失败 —— 全部 `None`。`HistorySession::open`（`history/mod.rs:721-733`）于是 `start = 0` → `replay_into(HISTORY_FILE, 0)` 全量重建 → 本次关闭时写出 v4。审计口径与父文档 §4.2 一致：**版本不可识别即全量重建，不写迁移脚本**。

三条回退路径（都不需要迁移）：

1. **代码回退**：旧二进制看到版本字节 4 → `cache::decode`（`blocklog.rs:834-848`）在 `bytes[0] != VERSION` 处返回 `None` → 旧 `checkpoint::read`（`jsonl/checkpoint.rs:72-79`）落到 `matches!(header[0], 1|2)` 也返回 `None` → 从日志重建并写回旧格式。历史日志本身**没有新增字段**，M4 对日志是零改动。
2. **缓存层**：删 `history/history-index.bin` 即强制重建（该文件没有 `.bak`：`link_backup`/`link_first_backup` 只被 `session/checkpoint.rs:180`、`:184` 调用，`history/checkpoint.rs` 不调用——发布前用 `rg link_first_backup runtime-sidecar/src` 复核一次）。
3. **单会话**：`rebuild_index` 命令（`history/ops.rs:2066`）已存在，可作为"不删文件也重建"的运维手段。

### 2.8 指针失效规则（含 compaction）

指针是 `(逻辑偏移, 长度)`，只有两件事能杀它：**字节变了** 或 **长度变了**。逐路径给结论：

| 路径 | 位置 | 对指针的影响 | 需要做什么 |
| --- | --- | --- | --- |
| `seal`（折叠明文前缀） | `jsonl/seglog.rs:699-786` | **无**：块里存的是同一份长度前缀字节，逻辑偏移不变（`:734` 注释），`blocklog::verify` 在丢明文前逐块 CRC 证明 | 无需动作；加回归测试锁定"seal 前后逻辑字节逐字相同" |
| `unseal`（还原明文） | `jsonl/seglog.rs:797-816` | **无**：只重写 `[0,to)` 的原样字节并删块文件 | 无需动作 |
| `AppendFile::truncate` → 可能触发 `unseal` | `jsonl/file.rs:104-114`、`jsonl/seglog.rs:1018-1032` | 只截 `>= to` 的尾部，`to` 之下的字节不动 | 无需动作；`Position::valid_log` 在下次打开时兜底 |
| `AppendFile::rewrite`（记录体重写） | `jsonl/seglog.rs:1034-…` | **全部失效** | 目前 history 路径不使用（`rg '\.rewrite\(' src` 只命中 seglog 自身与测试）。**规则：任何将来引入的记录体重写，必须在发布新日志前删除 `history-index.bin`**（它是可重建缓存，删是合法动作），并调用 `checkpoint_generation += 1` 让在飞快照作废（范式见 `history/mod.rs:132-135`） |
| `fork_copy`（新会话重编码日志） | `history/fork_copy.rs:357-437` | 只影响**目标**会话；目标目录是新建的、无检查点 | 无需动作；源会话日志只读 |
| `purge_session` | `history/purge.rs:14-33` | 整目录删除 | 无需动作 |
| 会话目录被外部替换 | — | `state.checkpoint_generation`（`history/mod.rs:679-680`）+ `Position::valid_log`（`jsonl/checkpoint.rs:52-55`） | 已有 |

**`Position` 校验与指针的关系**（验收项）：`Position::valid_log` 只证明"偏移前的最后 4 KiB 没变"，它是**第一道闸门而不是充分条件**。M4 因此要求每个指针单独过 §2.5 的四道校验，并且：

- 一个指针失败 = 整份缓存过期（冷开）/ 该次读失败（在线），**不得**降级成"跳过这个对象继续用索引"。后者会产出半份历史。
- 冷开期的失败必须走 `checkpoint::read` 返回 `None` 的同一条分支，不允许在 `open` 里"部分物化 + 部分指针"。

### 2.9 冷加载：为什么不会变慢，以及预读怎么做

**冷开（`history/mod.rs:695-781`）的读写量变化：**

| 阶段 | 今天 | M4 |
| --- | --- | --- |
| `snapshot`（`:714-720`） | 解码 + 解析**全部**对象体 | 解码 + 解析**可见集**对象体（+ 一张 `id→(offset,len)` 表） |
| `replay`（`:732-739`） | 从 `position.offset` 重放尾部 | 不变 |
| `legacy_replay`（`:722-730`） | 只在 `start == 0` 时 | 不变（版本闸门命中时走这里） |
| 随机读 | 0 | **0**（可见集内联） |

结论：**冷开应更快**（少了 65–75% 的对象体解码与哈希表插入），不是"用随机读换体积"。这是方案 B 的核心卖点，也是"随机读不劣化首屏"的结构性保证——首屏路径根本不碰随机读。

**预读只服务三类"确实需要旧版本体"的路径：**

1. **变更分页**（`context.rs:193`、`sync.rs:475`）：一页最多 128 条变更。收集本页需要的 `(id, Body)`，按 `offset` 升序排序；相邻指针 `gap ≤ 256 KiB` 合并成一段，每段一次 `bytes_between(path, run_start, run_end)`（压缩前缀时每个 1 MiB 块只解一次），段内按帧切片。单页预算 `PREFETCH_BYTES = 8 MiB` / `PREFETCH_FRAMES = 512`，超预算的 id 回退单帧读。
2. **管理型全量遍历**（`verify`、`gc`、`rebuild_index`、`fork`、`fork_copy`）：当"需要数 ≥ 32 或需要字节 ≥ 跨度的 25%"时，改成从 `min(offset)` 到 `max(offset)` 的 4 MiB 分块顺序扫描 + `HashSet` 过滤（顺带解压比逐帧重开 `Segment` 更省）。这条阈值写死成常量，便于灰度时调。
3. **在线 LRU**：`BodyReader.loaded` 按字节计预算（默认 32 MiB，`SYNAX_HISTORY_BODY_CACHE` 可覆盖），超预算按最久未用淘汰；`object_value_chunk`（`ops.rs:107`）本来就另有 `session.encoded_values` 的 2 条序列化缓存（`history/mod.rs:690`、`ops.rs:110-140`），两层不冲突。

### 2.10 观测与验收阀值

**先量基线（C0，不做改动）**：`history.open_phase` 已有 `snapshot` / `legacy_replay` / `replay` / `append_open` 四个阶段埋点（`history/mod.rs:713-750`），M4 增加第五个 `bodies`。

```bash
node --import tsx/esm scripts/session-storage-report.ts --root "$DATA_ROOT" --out /tmp/storage-before.json
# 最大会话重复 9 次冷开，取 p95（--perf 只在 os.tmpdir 副本上跑）
```

| 指标 | 判据 | 口径 |
| --- | --- | --- |
| `families` 里 `history/history-index.bin` | 下降 ≥ 40%（估算 65–75%），硬底线 40% | 同一会话目录前后对比 |
| 冷开 p95（最大真实会话） | ≤ 基线 × 1.0（预期 −15~30%），硬上限 × 1.1 | 9 次冷开 p95 |
| `history.open_phase{phase="bodies"}` | p95 ≤ 30 ms | 新增埋点 |
| **首屏延迟读次数** | **0**（`uiSnapshot` + 首个 `list_messages` 页 + `context_prompt` 期间 `body_reads` 计数不变） | 计数器断言，不只是时间 |
| 分页请求的延迟读 | 每页 ≤ 1 次随机读 / 返回项，且 p95 ≤ 基线 + 20% | `history_updates` / `history_sync` |
| 单次延迟读 p95 | ≤ 5 ms（未压缩段）/ ≤ 15 ms（压缩前缀命中） | `BodyReader` 计时 |
| 正确性 | `frames.tornFiles == 0`、`frames.unparsedFrames == 0`；抽样的 `list_messages` / `message_content` / `context_prompt` 与升级前**逐字相同** | 父文档 §6.1 |
| 回滚路径 | 旧二进制打开新会话成功（重建一次），`verify` 报 `ok:true` | 发布前手工一次 |

### 2.11 测试计划（`cargo test --lib storage::jsonl`）

必须新增（每条都能在改动前失败）：

1. **指针往返**：写 3 个对象 → 保存 → 读回，`objects` 的可见集与指针解出的体与写入逐字相同；`bodies.len() == 全部对象数`。
2. **压缩前缀**：`seal` 后仍然能按指针读出（走 `Reader::range` 分支）。
3. **`unseal` 之后**：`AppendFile::truncate` 触发 `unseal`，指针仍可读。
4. **指针被截断**：把日志截到某指针 `offset + 1`，冷开必须整体重建（`read` 返回 `None`），不得返回部分索引。
5. **指针被篡改**：把某个 `Body.n` 改大/改小 → 长度闸门拒绝 → 整体重建。
6. **错对象**：把两个指针的 `o` 互换 → `object_id != key` 闸门拒绝 → 整体重建。
7. **版本闸门**：手写 `history-index.bin` 为版本 3、schema 缺失、schema=1 三种，都必须 `None` 且不报错。
8. **可见集不变**：冷开后 `index.order`/`identity`/`first_revision`/`birth_order`/`changes`/`aux` 与"全量重放"得到的结果深比较相等（属性测试：随机 append/rollback/gc 序列，两种加载方式等价）。
9. **`Gc` 一致**：gc 后 `bodies` 不含被删 id，`prepare` 不写悬空槽位。
10. **append 无额外读**：`append_entities` 期间 `body_reads == 0`（锁死 §2.6 #7 的 `has()` 改造）。
11. **首屏无延迟读**：`seed` 一个 200 对象会话 → 关闭 → 重开 → 依次 `head_read`/`list_messages`/`context_prompt`，`body_reads` 保持 0。
12. **管理路径**：`verify`/`gc`/`rebuild_index`/`fork` 在大会话上结果与改动前相同（`body_reads > 0` 是预期的）。

回归锁（父文档 §6.2 的既有用例必须继续通过；行号已按当前树复核）：`history/tests.rs:1522`、`:2982`，`session/tests.rs:368`、`:1602`，`session/checkpoint/tests.rs:83`。

### 2.12 分步提交顺序（每步独立可回退）

| 步 | 内容 | 完成判据 |
| --- | --- | --- |
| **C0** | 埋点与基线：`bodies` 阶段、`body_reads`/`body_bytes` 计数、报告脚本取基线 JSON | 基线入库（不接任何行为） |
| **C1** | 新文件 `history/bodies.rs`：`Body`、`BodyReader::load`（四道闸门）、`prefetch`；纯新增 + 单测 | 单测 1/2/3/4/5/6 通过（尚未接线） |
| **C2** | 指针捕获：`commit`（`ops.rs:2276`）与 `replay_into`（`mod.rs:826`）填 `bodies`；检查点**双写**（内联 + 新增 `bodies` shadow 字段），仍按老格式读 | shadow 校验：真实会话上"指针解出的体 == 内联的体"100% 一致，计数为 0 不一致 |
| **C3** | 读路径接线：`object()`/`has()` 改造 §2.6 全部调用点；`reader` 装上但冷开仍走内联 → **行为不变**，只验证读路径可用 | 全套 `storage::jsonl` 通过；`body_reads` 在首屏路径为 0；管理路径结果一致 |
| **C4** | 切到"可见集内联 + 其余指针"：版本 4 + `schema=2`，删 shadow 字段，实现 §2.7 闸门 | 字节/冷开/正确性验收（§2.10）达标 |
| **C5** | 预读与预算：分页批量预读、管理路径顺序扫描阈值、LRU 预算、`PREFETCH_*` 常量 | 延迟读 p95 达标；分页 ≤ 1 次/项 |
| **C6** | 收尾：删除双写残留、文档/发布说明、`verify` 报告里加"指针越界计数" | 无死代码；`cargo clippy` 干净 |

C2 的"双写 shadow"是这套方案的关键：**用真实数据证明偏移登记正确，再切读**。任何一步回退只回一个 commit，不需要数据迁移（`.bin` 一律可重建）。

### 2.13 可中止条件（命中就停手，改走局部优化）

1. **C2 shadow 出现任何一次不一致**：说明偏移登记错（最可能是并行 `save_session` 与 `commit` 的边界，或 `frames`/`records` 下标错位）——停，不进入 C4。
2. **真实会话里"非可见对象"占检查点字节 < 40%**：收益不足以支撑随机读路径——停在 C3，改做父文档 M3（只把回执体引用化）。
3. **C4/C5 后冷开 p95 > 基线 × 1.1**，且 `bodies` 阶段已无可压缩空间（可见集体积本身就是瓶颈）——回 C3 的"仅引用化回执 + session root"，放弃对象去内联。
4. **分页请求出现 > 1 次随机读/返回项**，或单次延迟读 p95 > 25 ms 且预读无法合并（说明变更页跨全日志）——先在预读上收一轮；仍不达标则停。
5. **`fork`/`verify`/`gc` 在大会话上超过基线 2×**，且顺序扫描阈值调优无效——停（这三条是运维路径，不接受数量级回归）。
6. **发现任何需要重写记录体的路径**（例如未来给对象体加规范化重编码），而该路径无法保证"先删 `history-index.bin`"——停，先解决失效规则再谈 M4。

---

## 3. M5：work 快照写增量

### 3.1 先排除一个看起来最省事的做法

**不能**把增量折叠进"当前可见的 `runtime.work` 对象体"：

- 对象的 `object_id` 是 `sha256([kind, value, refs])`（`history/ops.rs:596-613`）。改体不改 id 会让 `verify`（`ops.rs:2030-2040`，逐对象重算摘要）与 `context_current`（`context.rs:662-676`，同款摘要校验）立即报不一致。
- 改体同时改 id 也不行：`changes`（`history/mod.rs:349-355`）、`history_entities.changes`、session root 的 `refs`、`message_content` 回传的 `objectId`、pin 与 fork 别名都按 id 引用。
- 所以**增量只能存在于"不是对象"的那一层**，即 `history_aux`（开放枚举 `AuxRecord` 带 `#[serde(other)] Unknown`，`history/mod.rs:149-169`）。

### 3.2 接口：锚点不变 + 单条累积增量

**写入接口（新命令，不是新 Record tag）：**

```
operation: "work_delta"            // 写命令，走 receipt 幂等（ops.rs:318-330）
payload: {
  "workId": "work_ab",
  "after": 7,                      // 客户端已写过的最后一个 delta 的 seq；0 表示"锚点之后第一条"
  "set":  { "status": "active", "nextAction": null, "updatedAt": "2026-…" },
  "push": { "observedSteps": { "expect": 3, "items": ["st_12"] } },
  "trunc":{ "ledger": { "keep": 24 } }
}
reply: { "workId": "work_ab", "seq": 8, "base": "sha256:…", "bytes": 1234 }
```

**落盘形态（唯一一处新形状，仍在 `AuxRecord::Set` 内）：**

```
key   = "work\0<workId>"                    // 命名空间未被占用（rg '"work\\0' 无命中）
value = { "base": "<锚点 object_id>", "seq": 8,
          "set": {...}, "push": {...}, "trunc": {...} }
```

一条 work 只留**一条** aux 记录（不是每条增量一条）：每次写都在内存里把新 ops 合并进现有 patch，所以

- aux 不会随步数增长（没有上百条增量、没有墓碑堆积）；
- 读侧 fold 是 O(1)（锚点 ∪ 一条 patch），不是"折上百条"；
- 顺序无关、幂等（同一 patch 重复应用结果相同）。

**写入校验（`work_delta` 里做，全部是 400 类错误）：**

1. `after` 必须等于现有 patch 的 `seq`（没有 patch 视为 0），否则 `WORK_DELTA_STALE` → Node 升级为整份锚点。
2. `workId` 必须对应一个**可见**的 `runtime.work` 身份（`identity_key("work", session, id)`，`history/mod.rs:896-898`），否则 `ObjectMissing`。
3. `set` 的键禁止 `id`/`sessionId`/`objectId`；键数 ≤ 32。
4. `push.items` ≤ 64；`after` 合并后的 patch 序列化 ≤ `MAX_WORK_DELTA_BYTES = 128 * 1024`，超限返回 `WORK_DELTA_TOO_LARGE` → Node 升级为锚点。
5. 一切通过后：`set_aux("work\0<id>", Some(merged))`（`history/ops.rs:767-773`）+ receipt，然后 `commit()`（`ops.rs:2251`）。

**提交成本**：一条 aux 帧 + `history_seal`。**不建 session root、不写 `history_entities`、不推 head、不产生新对象**——这正是父文档 §2 R1/R4 想削掉的写放大（今天每次 `saveRecord` 都会重建 root，见 `ops.rs:1986-2011`）。

**锚点规则（不新增任何写路径）**：仍然走现有 `append_entities`（`ops.rs:1853`）。锚点时机：

- 每步结束（`work-runtime.ts:268` 的 `afterStep`/`persistTerminal`）；
- `work.status` 进入终态（`:349`、`:413`）；
- `work.checkpoint` 变化（`:154`、`:198`）；
- 任何"patch 超预算 / `after` 失配 / 进程重启后首个 save"。

即 `work-runtime.ts:138`（运行启动）与 `:242`（工具调用后）改为写 delta，其余保持锚点——正好对上记忆里"每 step 一份全量锚点"的口径。

### 3.3 读接口：一个 fold 函数，三处接线

```rust
// history/mod.rs（或 bodies.rs 同级的新小模块）：
/// 折叠 work 增量；永不失败：任何不自洽都返回锚点原值。
fn fold_work(index: &SessionIndex, object: &HistoryObject) -> serde_json::Value
```

规则：

1. `object.kind != "runtime.work"` → 原值返回。
2. `id = object.value["id"]`，`patch = index.aux_value("work\0{id}")`（`history/mod.rs:650-652`）。
3. `patch["base"] != object.object_id` → 原值返回（锚点已换代 / fork 重映射 / 回滚后 base 失配，一律忽略）。
4. 依次应用 `set`（跳过保留键）、`push`（仅当当前数组长度 == `expect`）、`trunc`；任一步不自洽就停止并返回当前结果（**不许报错、不许返回空对象**）。
5. 结果的 `updatedAt` 用 `set` 里的值。

接线点（都只是"序列化前过一层"）：

| 位置 | 用途 |
| --- | --- |
| `history/ops.rs:1740-1744`（`list_indexed` 的 item 构造） | 冷开 hydration（`session-store.ts:331`）、`runtimeFacade.listHistoryObjects(sessionId,"list_work")`（`transport/http/agent-runtime.ts:733`） |
| `history/context.rs:193`（`history_updates`） | 增量 UI 同步 |
| `history/sync.rs:475`（`history_sync`） | 跨窗口/跨进程同步 |

`list_work` 的输出**形状不变**（今天就是 `object.value.clone()`），所以 Node 侧读逻辑零改动。

### 3.4 生命周期

| 事件 | 动作 | 位置 |
| --- | --- | --- |
| 新锚点写入 | 清 `work\0<id>`（patch 已被吸收） | `stage_append` 内 `object_inserted` 之后（`ops.rs:1980`） |
| `Gc` 删除 work 对象 | 同时清 `work\0<id>` | `mod.rs:451-462` 的 `AuxRecord::Gc` 分支 |
| `TruncateHead` / `rollback` | 不需要额外动作：`base` 不再等于当前可见锚点 → 自动忽略；下一次锚点写入时清掉 | fold 规则 3 |
| `fork` / `fork_copy` | 目标的 work 对象 id 被重映射（`fork_copy.rs:97-110`）→ `base` 失配 → fold 失效 → 目标显示锚点值（fork 的快照语义）。可选后续：在 `remap.record` 里用 `remap.objects` 改写 `delta.base` | `fork_copy.rs:394-437` |
| `purge_session` | 整目录删除 | `history/purge.rs:14-33` |
| 回放 | `AuxRecord::Set` 已被 `apply` 折叠进 `index.aux`（`mod.rs:422-447`），fold 读时生效；无需为 replay 单开分支 | — |

**冷开成本**：锚点在 `order` 里（已物化），patch 在 `aux` 里（已在检查点），**fold 不需要任何磁盘读**。这是 M5 与 M4 能叠加的前提。

### 3.5 兼容：不新增 `Record` tag，旧版本只降级为"滞后"

- `Record` 枚举（`record.rs:97-123`）**一个变体都不加**；`an_unknown_tag_is_a_parse_error`（`record.rs:194-197`）这条测试不动。新增的只有：
  - aux key（`AuxRecord::Set`，开放枚举，旧版本落到 `Unknown`，`mod.rs:463`）；
  - 命令名 `work_delta`（未知命令只影响"新 Node + 旧 sidecar"这一种组合，用能力握手挡住）。
- **能力握手**：`runtime-sidecar/src/transport/socket.rs:31` 的 `HANDSHAKE_CAPABILITIES` 增加 `"history_work_delta_v1"`；Node 侧沿用现成范式（`runtime-facade.ts:2181-2183`：重连后重新读 capability）。无此能力 → 只写锚点，行为等同今天。
- **降级方向**：
  - 旧二进制读新会话：`work\0…` 是未知 key 的 `Set`，进 `aux` 但没人读 → `list_work` 返回锚点值 = **最多滞后一个 step**，不是损坏；
  - 新二进制读旧会话：没有 `work\0…` → fold 原值返回，与今天完全一致。
- 发布说明必须写清"回退版本后 work 卡片最多滞后一个 step"这一条。

### 3.6 测试与验收

新增用例（Rust）：

1. `work_delta` 幂等：同 `requestId` 重放返回同一 `seq` 与同一回复体（复用 receipt 机制）。
2. `after` 失配 → `WORK_DELTA_STALE`；客户端随后写锚点 → 再写 delta 成功。
3. patch 超 `MAX_WORK_DELTA_BYTES` → `WORK_DELTA_TOO_LARGE`，且**没有**留下半条 patch。
4. fold 等价性：锚点 + N 条 delta 的最终值 == 一次性写入同样内容的整份锚点值（属性测试，含 `push` 的 `expect` 失配分支）。
5. `base` 失配（模拟 rollback/truncate 后旧 patch 残留）→ fold 返回锚点原值，不报错。
6. 锚点写入后 `work\0<id>` 消失；`Gc` 后消失。
7. 冷开：只有锚点 + 一条 patch 时，`list_work` 返回折叠值且 `body_reads == 0`（与 M4 联动）。
8. `record.rs` 无新增 tag：`rg '"t"\]\|serde(rename' runtime-sidecar/src/storage/jsonl/record.rs` 的变体数与基线一致（可用快照测试锁死 `Record` 的 tag 列表）。

Node 侧用例：

9. `workStore.save` 连续 5 次只改 `status/reason/updatedAt` → 只产生 1 次 `append_entities` + 4 次 `work_delta`（用现有 `runtime-facade.test.ts:550` 的 spy 风格）。
10. 终态 / `checkpoint` 变化 → 强制整份锚点。
11. 重启后 `after` 从 0 起算 → 首个 delta 收到 `WORK_DELTA_STALE` → 自动升级锚点 → 后续恢复 delta（自愈）。
12. capability 缺失 → 全量锚点路径（等同今天）。

体积验收（同一会话前后对比，口径同父文档 §6.1）：

| 指标 | 判据 |
| --- | --- |
| `frames.historyObjects.byKind["runtime.work"]` 份数 | 从 ~207 降到 ≈ 步数（估算 ≥ 5× 下降） |
| 会话目录字节 | 下降 ≥ 35%（与 M4 合计，父文档 §6.1 的统一口径） |
| `runtime.session.root` 帧数 | 明显下降（delta 不再建 root） |

### 3.7 分步提交顺序

| 步 | 内容 | 判据 |
| --- | --- | --- |
| **M5-0** | 同值不写（M5a）：`put_object_value`（`ops.rs:583-617`）在"与当前可见值仅差 `updatedAt`"时直接返回既有 `object_id`；`work-store.ts:92` 不改 `updatedAt` 语义 | `runtime.work` 份数下降；无协议变化；可独立回退 |
| **M5-1** | `work_delta` 写命令 + 校验 + aux 落盘 + capability；Node 侧只发"整份锚点"（不发 delta） | 命令可调用、幂等、无脏 patch；旧 Node 不受影响 |
| **M5-2** | fold 读路径（三处接线）+ 生命周期清理 | 冷开返回折叠值；Rust 单测 4/5/6/7 通过 |
| **M5-3** | Node 侧路由（patch 计算、`after` 计数、升级锚点、重启自愈） | Node 用例 9-12 通过；真实会话 `runtime.work` 份数达标 |
| **M5-4** | 灰度与观测：`work_delta` 与 `WORK_DELTA_STALE` 计数、发布说明、回滚说明 | 灰度期内 `WORK_DELTA_STALE` 比例 < 5% |

M5 与 M4 **无代码依赖**，但建议排在 M4 之后（M5 让 `objects` 更小，M4 的指针表与延迟读也随之变小）；若想先拿收益，M5-0 可单独先发。

### 3.8 可中止条件

1. **真实会话里 delta 中位体积 > 整份记录的 50%**（多半是 `ledger`/`verifications`/`requirements` 主导）→ 停，只保留 M5-0（同值不写）+ 每步锚点，不做 fold。
2. **fold 后 `list_work` 与"仅锚点"在多处不一致**且无法归因到 `base`/`expect` 失配 → 停，先补 fold 的单测再谈。
3. **`WORK_DELTA_STALE` 在灰度中 > 20%**（说明 Node 的 `after` 跟踪不稳）→ 停，退回全量锚点。
4. **任一方向出现"读不出 work 或读出半份 work"** → 立即停并回滚 M5-2，不改协议补救。
5. 若还需要触碰 `Record` 枚举才能表达某类增量 → **不做**（§4.1 硬约束）。

---

## 4. 总体提交顺序与交互

```
C0 基线 ─ C1 bodies.rs ─ C2 指针捕获(双写) ─ C3 读路径接线(行为不变) ─ C4 切换+版本闸门 ─ C5 预读
                                                                        │
                                                        M5-0 ─ M5-1 ─ M5-2 ─ M5-3 ─ M5-4
```

交互点（必须一起验证的三处）：

1. **`ops.rs:1983`**：M4 若不做 `has()` 改造，每次 append 都多一次块解码；M5 的 delta 写入不建 root，反而减少这条路径的调用次数——但 M4 仍必须修。
2. **`sync.rs:475` / `context.rs:193`**：M4 让它们变随机读，M5 让它们多一层 fold；两者的批量预读与 fold 必须放在"同一页取体之前"，否则 fold 会退化成逐条随机读。
3. **`Gc`**（`mod.rs:451-462`）：M4 要删 `bodies` 条目，M5 要删 `work\0…`，同一个分支里两件事，别各改一次。

---

## 5. 明确不做（本文范围外）

- 回执体去内联（父文档 M3）：同一套"引用 + 按偏移读"，但它是**唯一一处"降级会静默出错"**的地方（旧版本会把没有全文的回执当空回复），要单独做闸门与压测。
- reminder / 工具结果 blob 化（父文档 §5.1、§5.2）。
- `run` 快照的增量：机制与 §3.2 相同（key 用 `run\0<id>`），等 work 跑稳后再复制。
- 检查点里 `changes` 的裁剪：它是另一个量级问题（父文档未涉及），M4 不碰。
- 任何 `Record` 新 tag、任何 `HistoryObject` 新字段。

---

## 6. 未验证与开放问题

1. **残留内联比例（25–35%）是估算**：来自父文档 §1 的分桶（快照重写 6.51 MiB / 索引检查点 7.06 MiB），不是逐对象实测。C0 必须先用报告脚本给出"可见集 vs 非可见集"的真实字节切分，否则 §2.13 的第 2 条中止条件无法判定。
2. **冷开变快是结构推断**（少了对象体解码与插入），未经实测；C4 的判据里给了硬上限 ×1.1 兜底。
3. **`fork_copy` 的全量对象遍历**（`fork_copy.rs:372`）在指针化之后可能需要顺序扫描一遍日志；这条在大会话上是否可接受未验证，列入 C5 的观测项。
4. **`PREFETCH_*` 与 LRU 预算**（8 MiB / 512 帧 / 32 MiB）是初值，需要 C5 的实测调参；父文档 §8.2 也承认"M3 的随机读代价只有结构推断"。
5. **M5 的 patch 体积**取决于 `work-runtime.ts` 到底改哪些字段；`ledger`/`verifications` 若每步都变，`push`/`trunc` 的编码仍需一轮实测（M5-1 之后、M5-3 之前）。
6. **`after`/`seq` 协议是本文新引入的客户端状态**；进程重启、双窗口（同一会话两个 Node 进程）两种场景需要在 M5-3 里显式测——双窗口下两边都会写 patch，`after` 会立刻失配并各自升级锚点，行为正确但会多写锚点，需要观测确认比例。
