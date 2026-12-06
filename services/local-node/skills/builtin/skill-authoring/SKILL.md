---
name: skill-authoring
label: 技能编写
description: 创建、改造和校验 Synax skill。用户要新增 skill、把一套流程固化成可复用指令、调整 skill 的触发范围或落点时使用；先确认落点与触发条件，再写 frontmatter 和正文，最后验证能被注册和加载。
version: 1.0.0
synax:
  applies-to: [executor, planner]
  permission-hints: [write]
---

# 技能编写

Skill 是按需加载的操作说明：它改变模型遇到某类任务时的做法，不是存档资料。先判断这件事该不该写成 skill，再动文件。

## 先判断

- 已有 skill 覆盖同一领域：扩展那个 skill，不新增近似重复项。先用 `rg` 在 `services/local-node/skills/builtin` 和项目的 `.synax/skills` 里搜索关键词、工具名和流程名。
- 是"这套工具顺序反复出现，应该自动沉淀"：不要手写。运行时已有会话晋升逻辑，会把重复且未被纠正的顺序生成为 `<项目工作目录>/.synax/skills/auto-*`，并带试用期与归档。本 skill 处理的是有人评审、命名明确的 skill。
- 只是一次性任务说明：写进回复或项目文档，不占用 skill 目录。
- 需要新增代码能力：那是工具或服务，不是 skill。skill 只能约束和指引做法。

## 两步定形

1. **触发**：用户会怎么说、任务处在什么状态时才该加载。`description` 是自动选择 skill 的唯一信号，要写"做什么 + 什么时候用"，不写口号。
2. **加载时机**：默认 on-demand，由 `skill.load` 按需取；每次会话都必须生效的规则属于运行时 prompt 或项目规则（`AGENTS.md` / `CLAUDE.md`），不要用 skill 冒充。

## 落点

| 范围 | 路径 | 结果 |
| --- | --- | --- |
| 内建（随产品分发） | `services/local-node/skills/builtin/<name>/SKILL.md` | sourceId `synax-builtin`，调用 ID 为 `synax-builtin/<name>`；构建时由 `scripts/copy-native-modules.ts` 复制到 `server-dist/skills/builtin` |
| 用户级 | `resolveGlobalSkillsRoot()`（数据根下的 `skills` 目录） | 本机所有项目可见，来源类型为 `local` |
| 项目级 | `<项目工作目录>/.synax/skills/<name>/SKILL.md` | 只在该项目可见，随仓库走 |

一个目录一个 `SKILL.md`，目录名用 kebab-case 并与 `name` 一致。技能 ID 由「来源 ID / name」拼成，改名等于改 ID，会话里已固定的引用会失效。

## frontmatter 契约

解析器是 `services/local-node/modules/skills/skill-parser.ts`，只认下列字段：

```yaml
---
name: <kebab-case，与目录名一致>
label: <界面显示名，中文短标签>
description: <做什么 + 何时使用；必填>
version: 1.0.0
synax:
  applies-to: [executor, planner]
  profile-ids: []
  injection: on-demand
  required-capabilities: []
  requires-account: []
  permission-hints: [write]            # none|write|delete|shell|task|skill|external_path，仅作提示
---
```

- `description` 缺失时 `parseSkillFile` 抛错，`scanSkillsDirectory` 会静默跳过整个目录：文件在磁盘上，但技能不存在。这是"加了却没生效"的首要原因。
- 写错的 `synax` 字段不会报错，也不会生效。改完后用解析器读一遍，不靠肉眼判断。
- `injection: deterministic` 的技能由拥有方直接展开进 prompt，不进入可加载目录；不要依赖模型自己去 `skill.load` 它。
- `required-capabilities` 声明正文依赖的工具；工具不在当前会话时不要声明，否则技能描述的能力并不存在。
- 权限来自会话策略，`permission-hints` 只是提示，不能靠它放行任何操作。

## 正文写法

- 开头一句说明这条技能解决什么判断，然后直接进入步骤；不写背景故事和营销式介绍。
- 每一步都要有可观察的产出：文件、命令、工具调用或检查结果。
- 写真实命令、真实路径、真实工具 ID；不写"运行测试""确认无误"这类没有落点的指令。
- 写清边界：什么情况不要用本技能、什么结论必须标注未验证、哪些操作需要先确认。
- 引用其他技能用精确 ID（`synax-builtin/<name>`），不要复制对方正文；重复正文会随版本漂移。
- 控制长度：`skill.load` 会把全文放进上下文，一屏能读完最好；超过约 200 行时按「何时用 / 怎么做 / 检查」拆分或压缩。
- 与仓库规则冲突时，以 `AGENTS.md`、项目规则和运行时策略为准，不用技能绕过权限。

## 验证

内建技能改完后，在本仓库执行：

```bash
npx vitest run services/local-node/modules/skills/__tests__/skill-parser.test.ts
npx vitest run services/local-node/modules/skills/__tests__/skill-registry.test.ts
```

确认三件事：

1. **解析通过**：`name`、`description`、`applies-to` 与预期一致。
2. **注册可见**：`listSummaries` 结果里出现 `synax-builtin/<name>`，目标 profile 能看到、其他 profile 看不到。
3. **加载可用**：会话中用 `skill.load` 传精确 ID，返回正文且没有权限错误。

需要成为首页快捷入口时，再改 `client/src/features/quick-actions/quickActions.ts` 并补对应测试；只加 skill 时不要动 UI 目录。

## 完成标准

- 落点、触发条件和加载时机都已明确，且没有与既有技能重复。
- frontmatter 能被解析器读出预期字段，`description` 非空。
- 正文是步骤而不是资料，包含真实命令和边界。
- 注册与加载的检查已实际执行，结果写进回复；没执行的检查标注为未验证。
