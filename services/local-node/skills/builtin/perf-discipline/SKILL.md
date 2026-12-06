---
name: perf-discipline
label: 实现性能纪律
description: 编写或修改 UI、动画、列表、客户端渲染或会话侧栏时必须加载。先选已有且廉价的实现路径；禁止为小动画做每帧软栅格；禁止为状态点对全量会话做高频扫描。不要等做成性能问题再优化基础界面。
version: 1.0.0
synax:
  applies-to: [executor, planner, reviewer]
  injection: on-demand
  permission-hints: [none]
---

# 实现性能纪律

这是硬约束，不是建议。编写或修改 UI、动画、列表、客户端渲染或会话侧栏之前必须遵守。新实现从已有且廉价的路径入手。

## 先选廉价路径

- 先找这条热路径上已经存在且廉价的实现（共享 rAF ticker、CSS/合成器动画、按 id 订阅、增量索引、视口内更新），复用它。
- 为小特性选了更贵的路径，必须先说明为什么廉价路径不行。写不出来就换回去。
- 热路径必须先想清楚：调用频率、是否只作用于视口、数据量从几十到几千时的复杂度。禁止在渲染热路径做 O(n) 全量计算，除非 n 有明确死上限，并且每次事件或每帧只发生一次、且已能说明可接受。
- 「先跑通再优化」不能作为基础 UI、装饰动画、状态点、列表行或侧栏指示灯的实现借口。

## 动画与视觉

- 优先 CSS `transform` / `opacity`，或合成器能提到独立层处理的动画。
- 禁止为小动画、扫光、呼吸、闪烁做每帧软件栅格：包括每帧 `canvas` 绘制 / `getImageData` / `putImageData`、每帧改 SVG `d` 来重算轮廓、对大块文本用会强制重栅格的 `background-clip: text` 加上连续 `background-position`，以及对整棵子树做连续 `filter` / `blur`。
- 禁止无必要的连续 rAF 全局重绘。帧级工作必须进入已有的共享 `client/src/shared/core/frameTicker.ts`，只写需要动的 DOM，不得每帧 `setState`，不得再开一条全局 ticker。
- 离开视口、窗口失焦、或 `prefers-reduced-motion` 时停掉装饰动画。同时遵守 `AGENTS.md` 的 React 守则和 `client/src/shared/design/desktopPerformance.css`。

### 反例

- `client/src/features/agent-workspace/conversationFlow.css` 里 `.session-activity-group[data-live] .session-process-line-track`：用 `background-clip: text` 动画 `background-position` 做活动文字扫光。合成器抬不起来，120 Hz 或高 DPI 下每帧重栅格字形，面积随 DPR² 放大。后续只是改成 stepped，并在 `desktopPerformance.css` 里对高 DPI 关掉，说明这条路一开始就不该选。同类扫光还曾加在思考横幅文案上，同样被那份样式表禁掉。
- `client/src/features/agent-workspace/sessionPerformance.css` 曾用模糊滤镜盖住整段 transcript，切换会话时整棵子树被当成一块模糊层重新栅格。不要对大块内容做连续 blur/filter 当过渡。

正确方向：Q 头像把姿态动作放在宿主盒的 transform/opacity 上（`client/src/features/flow/ui/q-avatar/qAvatar.css`），而不是每帧软栅格一张脸。

## 列表与状态点

- 禁止为了一个状态点、角标或呼吸灯，对全量会话做高频扫描：不要在 rAF、短间隔 poll、或每次 live patch 里对全部会话做 `sessions.map` / `sessions.filter` / `summarizeSessionDots(全部行)`。
- 行状态从该行自己的快照或按 id 的订阅读取。分组或工作区汇总用增量索引：会话补丁进来时只更新受影响的键，而不是重新扫一遍列表。
- 视口外的行不要参加每帧或每次心跳的重算。
- 需要「哪些会话还在跑后台任务」这种跨行事实时，走已有的批量索引，而不是每行发请求或在客户端定时扫全部会话。正确形状见 `client/src/features/agent-workspace/state/sessionBackgroundTaskIndex.ts`：服务端一次给出活租约集合，客户端按 sessionId 查询，事件驱动刷新，慢轮询只作兜底。

### 反例

- 为会话列表状态点在渲染热路径上订阅整个 `useAgentSessionStore(s => s.sessions)`，每次任意会话的 live 更新都对全量列表 filter、建组并调用 `summarizeSessionDots`。状态点渲染不能以「全量会话扫描」为默认实现。相关路径：`client/src/features/agent-workspace/useSessionList.ts`、`sessionIntentGroups.ts`、`sessionStatusDot.ts`。
- 不要回到「每个会话行各自拉一份进程列表」，或「定时把全部会话扫一遍决定点亮哪一盏灯」。

## 检查

动手前必须能回答：调用频率是多少、是否只更新视口内的行或节点、数据到数千时是什么复杂度、现成廉价路径为什么不够。答不出就改方案，不要先落地再寄希望于后续优化。
