import type { MemoryRecord } from '../src/contracts.js';





































export type EvalGroup =
  | 'zh-natural'
  | 'zh-with-identifier'
  | 'identifier'
  | 'en'
  | 'mixed'
  | 'user-profile'
  | 'project-brief'
  | 'correction'
  | 'cross-lingual'
  | 'semantic';

export const EVAL_PROJECT = 'proj_synax';
export const OTHER_PROJECT = 'proj_other';

export const EVAL_SUBJECT = 'user_eval';


export const EVAL_NOW = '2026-11-02T00:00:00.000Z';

type MemorySeed = Pick<MemoryRecord, 'id' | 'kind' | 'title' | 'content'> &
  Partial<
    Pick<
      MemoryRecord,
      | 'projectId'
      | 'tags'
      | 'confidence'
      | 'status'
      | 'createdAt'
      | 'updatedAt'
      | 'expiresAt'
      
      | 'scope'
      | 'subjectId'
      | 'facet'
      | 'pinned'
      | 'correction'
    >
  >;

function memory(seed: MemorySeed): MemoryRecord {
  return {
    schema: 1,
    projectId: EVAL_PROJECT,
    tags: [],
    confidence: 0.8,
    key: seed.id,
    origin: {
      source: 'agent',
      sessionId: null,
      runId: null,
      stepId: null,
      toolCallId: null,
    },
    supersedes: [],
    stats: { retrievals: 0, lastRetrievedAt: null, accepted: 0, rejected: 0 },
    status: 'active',
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
    expiresAt: null,
    ...seed,
  };
}

export const MEMORY_FIXTURES: MemoryRecord[] = [
  memory({
    id: 'mem_001',
    kind: 'decision',
    title: '本地历史存储选择 JSONL 而非 SQLite',
    content:
      '会话历史与业务元数据写入 Rust sidecar 的 JSONL 追加日志，而不是 SQLite。原因是单写者加 revision fence 的崩溃可见性可控，且免去跨平台原生依赖打包；代价是查询能力弱，要索引只能放内存。',
    tags: ['storage', 'rust', 'architecture'],
    confidence: 0.9,
  }),
  memory({
    id: 'mem_002',
    kind: 'convention',
    title: '新增文件按领域放最小归属目录',
    content:
      '新增文件先确认领域与层级：领域规则放 modules 下的领域目录，外部适配放 infrastructure，协议入口放 transport/http。禁止把多领域逻辑塞进一个文件，也不要为可能复用提前建 utils.ts。',
    tags: ['convention', 'structure'],
    confidence: 0.85,
  }),
  memory({
    id: 'mem_003',
    kind: 'preference',
    title: '用户要求默认中文回答',
    content:
      '面向用户的说明、方案与总结默认使用简体中文；代码、路径和标识符保持原样，不翻译。',
    tags: ['preference', 'language'],
    confidence: 0.95,
  }),
  memory({
    id: 'mem_004',
    kind: 'risk',
    title: 'macOS 打包不生成 ZIP',
    content:
      'macOS 只生成 DMG，发布校验和自动更新清单统一用 DMG。若改回 ZIP 会导致更新器校验失败。',
    tags: ['release', 'macos', 'risk'],
    confidence: 0.9,
  }),
  memory({
    id: 'mem_005',
    kind: 'pattern',
    title: '测试文件与源码就近放置',
    content:
      '单元测试放在被测文件邻近的 __tests__ 目录或同名 test 文件，沿用现有命名；共享抽象要覆盖各使用场景的契约而不是单个调用方。',
    tags: ['testing', 'convention'],
    confidence: 0.8,
  }),
  memory({
    id: 'mem_006',
    kind: 'insight',
    title: '上下文压缩按 token 预算选择分段',
    content:
      '历史压缩不按消息条数，而是按 token 预算贪心装填并记录遗漏账本；否则长工具输出会挤掉最近的用户指令。',
    tags: ['context', 'performance'],
    confidence: 0.85,
  }),
  memory({
    id: 'mem_007',
    kind: 'decision',
    title: 'Rust sidecar 是业务元数据的唯一写者',
    content:
      'TypeScript 侧的 BusinessStore 只做同步缓存，所有 metadata 写操作必须走 sidecar 的 revision 比较命令；绕过会破坏跨进程一致性。',
    tags: ['rust', 'storage'],
    confidence: 0.9,
  }),
  memory({
    id: 'mem_008',
    kind: 'convention',
    title: '提交按可回滚变更拆分',
    content:
      '一个提交只做一个可独立回滚的变更，不混入格式化或无关重构；提交说明写清动机与影响面。',
    tags: ['git', 'convention'],
    confidence: 0.75,
  }),
  memory({
    id: 'mem_009',
    kind: 'preference',
    title: '界面与文档不使用 emoji',
    content: '用户要求界面文案、文档与提交信息不使用 emoji 和感叹号式语气。',
    tags: ['preference', 'writing'],
    confidence: 0.9,
  }),
  memory({
    id: 'mem_010',
    kind: 'risk',
    title: '脚本沙箱会改写 HOME',
    content:
      'python-run 与 run 的沙箱把 HOME 指向沙箱目录，脚本里用波浪号会写到沙箱而不是真实家目录；读取用户数据必须用显式绝对路径。',
    tags: ['sandbox', 'python'],
    confidence: 0.85,
  }),
  memory({
    id: 'mem_011',
    kind: 'pattern',
    title: '版本号以 .env.synax.version 为单一来源',
    content:
      '发布版本只改 .env.synax.version，再由 version:synax:* 脚本同步 package、lockfile、CLI 与桌面版本；不要手工分别改 package.json。',
    tags: ['release', 'version'],
    confidence: 0.9,
  }),
  memory({
    id: 'mem_012',
    kind: 'decision',
    title: '项目记忆检索不引入向量数据库',
    content:
      '项目级记忆规模在千条量级，内存倒排加 BM25 足够；引入向量库会带来双写、迁移与打包体积成本，收益不匹配。',
    tags: ['memory', 'performance'],
    confidence: 0.85,
  }),
  memory({
    id: 'mem_013',
    kind: 'insight',
    title: '中文查询用子串匹配召回接近零',
    content:
      '按空白和标点分词的子串匹配会把整句中文当成一个词，导致记忆机制怎么保存这类查询几乎召回不到任何条目，需要 bigram 或分词。',
    tags: ['memory', 'search', 'chinese'],
    confidence: 0.9,
  }),
  memory({
    id: 'mem_014',
    kind: 'convention',
    title: '前端不添加冗余说明文案',
    content:
      '界面靠视觉层级和主操作自解释，不加 slogan、教学段落或每区块的帮助说明；必要补充用 info 图标加 tooltip。',
    tags: ['frontend', 'ui'],
    confidence: 0.8,
  }),
  memory({
    id: 'mem_015',
    kind: 'risk',
    title: '不要在小改动后跑全量构建',
    content:
      '全量 build 与全量测试都很慢，小改动只跑受影响文件的类型检查与定向测试，交付前再跑一次全量。',
    tags: ['build', 'workflow'],
    confidence: 0.8,
  }),
  memory({
    id: 'mem_016',
    kind: 'pattern',
    title: '合并任务在独立 worktree 中执行',
    content:
      '冲突解决与合并验证在专用 worktree 内完成，源分支和目标分支都不在用户当前工作区上直接操作。',
    tags: ['git', 'worktree'],
    confidence: 0.75,
  }),
  memory({
    id: 'mem_017',
    kind: 'decision',
    title: '看板与研发入口只读缓存',
    content:
      'workspace.search 读取本地索引；需要实时状态时读取对应的工作区文件。',
    tags: ['enterprise', 'cache'],
    confidence: 0.8,
  }),
  memory({
    id: 'mem_018',
    kind: 'insight',
    title: 'token 计数缓存有上界',
    content:
      'countTokens 的 memo 缓存按条目数、字符总量和单条文本长度三重上界，避免长会话无限保留文本。',
    tags: ['context', 'performance', 'token'],
    confidence: 0.8,
  }),
  memory({
    id: 'mem_019',
    kind: 'preference',
    title: '交付必须说明未验证项',
    content:
      '报告分为已验证、未验证与原因三部分，禁止用应该可以代替证据；未跑过的检查要明确说没跑。',
    tags: ['preference', 'reporting'],
    confidence: 0.9,
  }),
  memory({
    id: 'mem_020',
    kind: 'convention',
    title: '自定义组件颜色用 light-dark 成对值',
    content:
      '产品界面自绘颜色使用 light-dark 成对值以跟随主题，不要硬编码永久浅色。',
    tags: ['frontend', 'theme'],
    confidence: 0.75,
  }),
  memory({
    id: 'mem_021',
    kind: 'risk',
    title: 'Windows 路径必须用 path.join',
    content:
      '跨平台路径拼接一律用 path.join 或 path.resolve，不要手写反斜杠或正斜杠拼接；WSL 场景还有独立分支。',
    tags: ['windows', 'path'],
    confidence: 0.8,
  }),
  memory({
    id: 'mem_022',
    kind: 'pattern',
    title: '技能加载后必须检查回执',
    content:
      'skill.load 返回的 receipt 决定技能是否可用；未确认加载成功就引用技能内容是错的。',
    tags: ['skill', 'workflow'],
    confidence: 0.8,
  }),
  memory({
    id: 'mem_023',
    kind: 'decision',
    title: '上下文包以 nodeId 为锚点组装',
    content:
      'buildContext 以协调树节点为锚点收集决策、证据与记忆块；缺少 nodeId 时降级为项目级并记录 warning。',
    tags: ['context', 'architecture'],
    confidence: 0.75,
  }),
  memory({
    id: 'mem_024',
    kind: 'insight',
    title: '长文本记忆很少被正确复用',
    content:
      '单条记忆超过两千字符后基本不会被模型正确复用，反而挤占注入预算；应拆成短事实而不是写成文档。',
    tags: ['memory', 'prompt'],
    confidence: 0.85,
  }),
  memory({
    id: 'mem_025',
    kind: 'risk',
    title: '临时产物不要留在仓库根目录',
    content:
      '调试截图、benchmark 输出与临时脚本写到 .synax/tmp 或系统临时目录，不要新增根目录杂项文件。',
    tags: ['hygiene', 'repo'],
    confidence: 0.7,
  }),
  memory({
    id: 'mem_026',
    kind: 'convention',
    title: '界面文案集中在 i18n 词表',
    content:
      '界面字符串放 client/src/shared/lib/i18n.ts，双语并列维护；组件内不要硬编码中文字面量。',
    tags: ['frontend', 'i18n'],
    confidence: 0.8,
  }),
  memory({
    id: 'mem_027',
    kind: 'pattern',
    title: '改动前先读现有实现',
    content:
      '修改前必须先读目标文件与相邻实现，优先复用已有能力；重复实现近似逻辑视为缺陷。',
    tags: ['workflow', 'quality'],
    confidence: 0.85,
  }),
  memory({
    id: 'mem_028',
    kind: 'decision',
    title: '推 main 前汇总变更并对比上个 tag',
    content:
      '向 main 推送前汇总本次变更，与上一个版本 tag 对比，再决定 patch 还是 minor 递增。',
    tags: ['release', 'git'],
    confidence: 0.8,
  }),
  memory({
    id: 'mem_029',
    kind: 'risk',
    title: '大文件必须分页读取',
    content:
      '超过单页上限的文件要用 byteOffset 与 nextByteOffset 续读，直接整读会截断且可能触发变更冲突。',
    tags: ['tooling', 'files'],
    confidence: 0.75,
  }),
  memory({
    id: 'mem_030',
    kind: 'insight',
    title: '沙箱守卫是护栏不是安全沙箱',
    content:
      '脚本沙箱的审计钩子是护栏，不能当作强化隔离；不要用它处理不可信输入或凭据。',
    tags: ['sandbox', 'security'],
    confidence: 0.8,
  }),
  memory({
    id: 'mem_031',
    kind: 'convention',
    title: '领域层不依赖外部细节',
    content:
      '领域与核心逻辑不直接依赖 HTTP、文件系统、进程或桌面框架，由入口层编排、适配器实现外部交互。',
    tags: ['architecture', 'convention'],
    confidence: 0.85,
  }),
  memory({
    id: 'mem_032',
    kind: 'preference',
    title: '方案先讲取舍再讲步骤',
    content: '先给出选型取舍与理由，再给实施步骤；不要先铺陈步骤再补理由。',
    tags: ['preference', 'writing'],
    confidence: 0.8,
  }),
  memory({
    id: 'mem_033',
    kind: 'risk',
    title: '工具授权按会话粒度校验',
    content:
      '工具授权在每次调用时按会话与 run 校验，跨会话复用授权会失败，不要假设一次授权长期有效。',
    tags: ['permission', 'session'],
    confidence: 0.75,
  }),
  memory({
    id: 'mem_034',
    kind: 'pattern',
    title: '变更说明只写真实 diff 与已执行检查',
    content:
      '写提交或 PR 说明时只引用真实工作区 diff 和实际执行过的检查，不补写未运行的验证。',
    tags: ['reporting', 'git'],
    confidence: 0.8,
  }),
  memory({
    id: 'mem_035',
    kind: 'decision',
    title: '记忆按 projectId 隔离',
    content:
      '记忆记录带 projectId 并在检索时强制过滤，跨项目共享必须显式提升为 global 作用域，默认不允许。',
    tags: ['memory', 'isolation'],
    confidence: 0.9,
  }),
  memory({
    id: 'mem_036',
    kind: 'insight',
    title: '注入预算用 token 而不是条数',
    content:
      '固定条数注入在长记忆下会吃掉上千 token；应按 token 预算贪心装填并给单条上限。',
    tags: ['memory', 'prompt', 'performance'],
    confidence: 0.85,
  }),
  memory({
    id: 'mem_037',
    kind: 'convention',
    title: '改算法前先建 baseline',
    content:
      '任何声称提升效果的改动，先在固定评测集上跑出现状基线并记录指标，否则无法验收。',
    tags: ['testing', 'benchmark'],
    confidence: 0.85,
  }),
  memory({
    id: 'mem_038',
    kind: 'risk',
    title: '会话历史没有全文检索',
    content:
      '历史只有 JSONL 追加与内存分页，没有倒排索引；关键词搜索只能线性扫描，大历史下很慢。',
    tags: ['storage', 'search'],
    confidence: 0.75,
  }),
  memory({
    id: 'mem_039',
    kind: 'decision',
    title: '当前不承诺纯语义检索',
    content:
      '在没有 embedding 通道前，改写型查询不承诺命中；这类需求归入后续阶段而不是当前验收。',
    tags: ['memory', 'scope'],
    confidence: 0.8,
  }),
  memory({
    id: 'mem_040',
    kind: 'pattern',
    title: '检索文件优先用专用工具',
    content:
      '找文件用 glob 或 list，找内容用 rg；用 bash 拼 grep 会失去忽略规则与编码处理。',
    tags: ['tooling', 'search'],
    confidence: 0.7,
  }),

  
  memory({
    id: 'mem_p01',
    kind: 'preference',
    title: '单轮回复控制在十行左右',
    content:
      '用户希望单轮回复控制在十行左右，先给结论再给依据；需要展开时先问一句，不要一次铺满整屏。',
    tags: ['preference', 'style'],
    confidence: 0.9,
    scope: 'user',
    subjectId: EVAL_SUBJECT,
    facet: 'preference',
  }),
  memory({
    id: 'mem_p02',
    kind: 'preference',
    title: 'shell 是 zsh，node 由 fnm 管理',
    content:
      '用户默认 shell 是 zsh，node 由 fnm 管理（当前 node 22），不要建议用 nvm 或 brew 安装 node。',
    tags: ['preference', 'environment'],
    confidence: 0.85,
    scope: 'user',
    subjectId: EVAL_SUBJECT,
    facet: 'expertise',
  }),
  memory({
    id: 'mem_p03',
    kind: 'preference',
    title: '依赖安装统一 pnpm',
    content:
      '用户所在仓库统一用 pnpm 安装依赖（package manager: pnpm），禁止 npm install 或 yarn add；lockfile 只保留 pnpm-lock.yaml。',
    tags: ['preference', 'tooling'],
    confidence: 0.9,
    scope: 'user',
    subjectId: EVAL_SUBJECT,
    facet: 'preference',
  }),
  memory({
    id: 'mem_p04',
    kind: 'preference',
    title: '提交前先看 diff，不要自动 commit',
    content:
      '改完后用户习惯先看 diff 摘要与受影响文件，再决定是否提交；不要自动 commit（no automatic commits）。',
    tags: ['preference', 'git'],
    confidence: 0.8,
    scope: 'user',
    subjectId: EVAL_SUBJECT,
    facet: 'preference',
  }),
  memory({
    id: 'mem_p05',
    kind: 'preference',
    title: '不接受每一步都确认',
    content:
      '用户不喜欢每一步都要确认；可回滚的小改动直接做，只在范围、正确性或安全有缺口时提问。',
    tags: ['preference', 'workflow'],
    confidence: 0.85,
    scope: 'user',
    subjectId: EVAL_SUBJECT,
    facet: 'workflow',
  }),
  memory({
    id: 'mem_p06',
    kind: 'preference',
    title: '界面文案用简体汉字，标识符保持英文',
    content:
      '界面文案写简体汉字，代码标识符、日志键与提交信息头保持英文，两者不要混在同一个字符串里。',
    tags: ['preference', 'language'],
    confidence: 0.85,
    scope: 'user',
    subjectId: EVAL_SUBJECT,
    facet: 'identity',
  }),
  memory({
    id: 'mem_p07',
    kind: 'preference',
    title: '时区 Asia/Shanghai',
    content:
      '用户时区 Asia/Shanghai（timezone: Asia/Shanghai），日期与排期按本地时间理解，不要用 UTC 直接汇报。',
    tags: ['preference', 'time'],
    confidence: 0.9,
    scope: 'user',
    subjectId: EVAL_SUBJECT,
    facet: 'identity',
  }),
  memory({
    id: 'mem_p08',
    kind: 'preference',
    title: '分支命名用 feat 或 fix 前缀',
    content:
      '分支命名用 feat/ 或 fix/ 前缀加短横线描述（feat/short-description），不直接推发布分支。',
    tags: ['preference', 'git'],
    confidence: 0.8,
    scope: 'user',
    subjectId: EVAL_SUBJECT,
    facet: 'workflow',
  }),
  memory({
    id: 'mem_p09',
    kind: 'preference',
    title: '长文档与长汇报的处理偏好',
    content:
      'Long-document handling。长文档与长汇报的处理方式：一、超过两千字的材料先给三到五行摘要，再给分节目录，正文放附录而不是一次贴完；二、汇报按结论、证据、未验证项三段组织，' +
      '不要按时间顺序复述过程；三、同一张表不要重复出现，第二次引用写“见上表”；四、代码改动摘要只列受影响的文件与函数名，不要粘大段代码；五、需要用户决策的点集中放在最后，一次最多三个问题；六、' +
      '长任务的中间进度用一行说明当前阶段与剩余步骤，不要每次重述背景；七、材料本身有歧义时先列出歧义点再动手，不要自行假设；八、周报与评审意见都按上述顺序，不要混用两种格式；九、' +
      '不要复述用户已经说明过的上下文；十、以上规则同时适用于桌面端界面说明、发布说明与代码评审三种场景，长条目本身也会被注入预算截断，因此摘要必须写在开头。',
    tags: ['preference', 'writing', 'long'],
    confidence: 0.8,
    scope: 'user',
    subjectId: EVAL_SUBJECT,
    facet: 'workflow',
  }),
  memory({
    id: 'mem_p10',
    kind: 'preference',
    title: '示例代码要带文件路径与行号',
    content:
      '示例代码要带真实文件路径与行号引用，不要贴没有出处的片段。',
    tags: ['preference', 'reporting'],
    confidence: 0.78,
    scope: 'user',
    subjectId: EVAL_SUBJECT,
    facet: 'expertise',
  }),
  memory({
    id: 'mem_p11',
    kind: 'preference',
    title: '工具失败要原样说出来',
    content:
      '工具调用失败或权限被拒绝时必须原样说出来，不要悄悄换成未验证的替代方案。',
    tags: ['preference', 'reporting'],
    confidence: 0.85,
    scope: 'user',
    subjectId: EVAL_SUBJECT,
    facet: 'constraint',
  }),

  
  memory({
    id: 'mem_b01',
    kind: 'decision',
    title: '仓库结构：桌面端 client 与本地服务',
    content:
      '仓库根有两个应用：Electron 桌面端 client/ 与本地服务 services/local-node；共享包在 packages/，一次性脚本在 scripts/。',
    tags: ['project', 'structure'],
    confidence: 0.9,
    facet: 'decision',
  }),
  memory({
    id: 'mem_b02',
    kind: 'decision',
    title: '本地服务监听 127.0.0.1:4318',
    content:
      '本地服务监听 127.0.0.1:4318（port 4318），客户端通过该端口调 HTTP API；改端口要同步 client 的默认地址。',
    tags: ['project', 'runtime'],
    confidence: 0.85,
    facet: 'decision',
  }),
  memory({
    id: 'mem_b03',
    kind: 'risk',
    title: 'DATA_ROOT 是 ~/.synax/v3',
    content:
      '运行时数据（会话、看板缓存、memory 库）都落在 DATA_ROOT，即 ~/.synax/v3（~/.synax/v2 只读兼容）；测试用临时目录，不要写进真实家目录。',
    tags: ['project', 'storage'],
    confidence: 0.85,
    facet: 'risk',
  }),
  memory({
    id: 'mem_b04',
    kind: 'insight',
    title: 'memory 记录写在 DATA_ROOT/memory/records',
    content:
      'memory 包的 JSONL 段写在 <DATA_ROOT>/memory/records，snapshot.json 记录最后段号，lock 文件保证单写者；只读打开不碰 lock。',
    tags: ['project', 'memory', 'storage'],
    confidence: 0.85,
    facet: 'constraint',
  }),
  memory({
    id: 'mem_b05',
    kind: 'convention',
    title: '测试统一用 vitest',
    content:
      '单元测试与集成测试都用 vitest（test runner: vitest），位于 __tests__ 目录，命令 npm test 或 vitest run <path>。',
    tags: ['project', 'testing'],
    confidence: 0.85,
    facet: 'convention',
  }),
  memory({
    id: 'mem_b06',
    kind: 'convention',
    title: 'Rust sidecar 用 cargo 构建',
    content:
      'runtime sidecar 是 Rust 写的，用 cargo 构建，脚本 runtime-sidecar:build 产出 release 二进制；改 Rust 代码要重跑该脚本。',
    tags: ['project', 'rust', 'build'],
    confidence: 0.8,
    facet: 'convention',
  }),
  memory({
    id: 'mem_b07',
    kind: 'convention',
    title: '发布产物上传到 COS',
    content:
      '桌面发布把 DMG、校验和与自动更新清单上传到对象存储 COS，清单指向最新 DMG。',
    tags: ['project', 'release'],
    confidence: 0.8,
    facet: 'constraint',
  }),
  memory({
    id: 'mem_b08',
    kind: 'insight',
    title: '记忆注入预算 600 token',
    content:
      '记忆注入预算默认 600 token（injection budget: 600），可由 <DATA_ROOT>/config/memory.json 的 budgetTokens 覆盖；' +
      '单条截断 800 字符。',
    tags: ['project', 'memory', 'budget'],
    confidence: 0.85,
    facet: 'constraint',
  }),
  memory({
    id: 'mem_b09',
    kind: 'convention',
    title: '发布分支是 main，CI 在合并请求上跑',
    content:
      '发布分支是 main，功能分支合并后才推 main；CI 在合并请求上跑类型检查与单测。',
    tags: ['project', 'git', 'release'],
    confidence: 0.8,
    facet: 'convention',
  }),
  memory({
    id: 'mem_b10',
    kind: 'decision',
    title: '模块地图：入口、领域、适配器与共享包',
    content:
      '仓库模块地图：client/ 是 Electron 桌面端（React + Vite，界面词表在 client/src/shared/lib/i18n.ts）；' +
      'services/local-node/modules/ 按领域分层——agent-runtime 负责回合编排与上下文组装，git-workspaces 管理仓库与 worktree，' +
      'skills 管理技能加载，workspace-search 检索本地工作区，memory 处理记忆注入；services/local-node/infrastructure/ 放 HTTP 协议入口、' +
      '存储与进程适配；packages/ 放无外部依赖的共享包，其中 packages/memory 零依赖、由入口注入 tokenizer；scripts/ 放一次性基准与发布脚本；' +
      'runtime-sidecar 是 Rust 写者，负责会话历史与业务元数据的追加日志。改任何一层前先确认它属于入口、领域、适配器还是共享包。',
    tags: ['project', 'structure', 'long'],
    confidence: 0.8,
    facet: 'decision',
  }),

  

  memory({
    id: 'mem_c01',
    kind: 'correction',
    title: '纠错：client 不得 import 后端实现',
    content:
      '上次把 services/local-node/modules 的实现直接 import 进 client，类型检查一次报七十条 ES2021 错误。正确做法：' +
      'client 只用 *-contracts 类型模块或本地镜像类型（import contracts only）。',
    tags: ['correction', 'client'],
    confidence: 0.8,
    correction: {
      status: 'active',
      severity: 'medium',
      cause: 'review',
      enforcement: 'require',
      occurrences: 1,
      firstOccurredAt: '2026-10-02T00:00:00.000Z',
      lastOccurredAt: '2026-10-02T00:00:00.000Z',
      remedy: 'client 只用 *-contracts 类型模块，不 import 后端实现',
    },
  }),
  memory({
    id: 'mem_c02',
    kind: 'correction',
    title: '复犯：client 又 import 了后端实现（第二次）',
    content:
      '同一错误第二次发生：client/src/transport 里又 import 了 git-workspaces 的实现模块（backend implementation），' +
      '类型检查再次报 toSorted 与 Object.hasOwn 缺失。复犯说明写代码前要先扫 import。',
    tags: ['correction', 'repeat', 'client'],
    confidence: 0.9,
    correction: {
      status: 'active',
      severity: 'high',
      cause: 'user',
      enforcement: 'block',
      occurrences: 2,
      firstOccurredAt: '2026-10-18T00:00:00.000Z',
      lastOccurredAt: '2026-10-18T00:00:00.000Z',
      remedy: '写 client 代码前先扫 import，禁止 import 后端实现模块',
    },
  }),
  memory({
    id: 'mem_c03',
    kind: 'correction',
    title: '纠错：不要 stash 掉别人的改动',
    content:
      '为了跑测试把共享工作区里别人的改动 git stash 收起是错的；必须保留，必要时新建 worktree。',
    tags: ['correction', 'git'],
    confidence: 0.8,
    correction: {
      status: 'active',
      severity: 'medium',
      cause: 'user',
      enforcement: 'require',
      occurrences: 1,
      firstOccurredAt: '2026-10-05T00:00:00.000Z',
      lastOccurredAt: '2026-10-05T00:00:00.000Z',
      remedy: '不要 stash 共享工作区里别人的改动，必要时新建 worktree',
    },
  }),
  memory({
    id: 'mem_c04',
    kind: 'correction',
    title: '纠错：类型检查用 tsc --noEmit',
    content:
      '为验证一个类型改动跑了全量 build，浪费数分钟；正确做法是 npx tsc --noEmit -p 目标 tsconfig。',
    tags: ['correction', 'build'],
    confidence: 0.8,
    correction: {
      status: 'active',
      severity: 'low',
      cause: 'review',
      enforcement: 'advise',
      occurrences: 1,
      firstOccurredAt: '2026-10-06T00:00:00.000Z',
      lastOccurredAt: '2026-10-06T00:00:00.000Z',
      remedy: '类型检查用 npx tsc --noEmit -p 目标 tsconfig，不要全量 build',
    },
  }),
  memory({
    id: 'mem_c05',
    kind: 'correction',
    title: '纠错：packages 内不 import node:fs',
    content:
      '领域包不得 import node:fs 或 process；测试需要文件系统时走注入的端口。',
    tags: ['correction', 'boundary'],
    confidence: 0.8,
    correction: {
      status: 'active',
      severity: 'medium',
      cause: 'review',
      enforcement: 'require',
      occurrences: 1,
      firstOccurredAt: '2026-10-08T00:00:00.000Z',
      lastOccurredAt: '2026-10-08T00:00:00.000Z',
      remedy: 'packages 内禁止 import node:fs 或 process，测试走注入端口',
    },
  }),
  memory({
    id: 'mem_c06',
    kind: 'correction',
    title: '纠错：契约改动要同步 client 镜像类型',
    content:
      '改了服务端接口契约却忘了同步 client 的镜像类型，客户端类型检查爆红；契约变更必须同时改 client 的类型声明。',
    tags: ['correction', 'client', 'contract'],
    confidence: 0.8,
    correction: {
      status: 'active',
      severity: 'medium',
      cause: 'test',
      enforcement: 'require',
      occurrences: 1,
      firstOccurredAt: '2026-10-10T00:00:00.000Z',
      lastOccurredAt: '2026-10-10T00:00:00.000Z',
      remedy: '改服务端契约时同步改 client 的镜像类型声明',
    },
  }),
  memory({
    id: 'mem_c07',
    kind: 'correction',
    title: '纠错：改 .env 后要重启本地服务',
    content:
      '改 .env 后没有重启本地服务，读到的还是旧值；改完必须重启再看日志。',
    tags: ['correction', 'runtime'],
    confidence: 0.8,
    correction: {
      status: 'active',
      severity: 'medium',
      cause: 'runtime',
      enforcement: 'require',
      occurrences: 1,
      firstOccurredAt: '2026-10-12T00:00:00.000Z',
      lastOccurredAt: '2026-10-12T00:00:00.000Z',
      remedy: '改完 .env 必须重启本地服务再看日志',
    },
  }),
  memory({
    id: 'mem_c08',
    kind: 'correction',
    title: '复犯：改 .env 又忘记重启（第二次）',
    content:
      '同一错误复犯：改完 .env 直接看客户端日志，仍显示旧端口，原因是本地服务没重启；第二次记录下来作为复犯证据。',
    tags: ['correction', 'repeat', 'runtime'],
    confidence: 0.9,
    correction: {
      status: 'active',
      severity: 'high',
      cause: 'runtime',
      enforcement: 'block',
      occurrences: 2,
      firstOccurredAt: '2026-10-20T00:00:00.000Z',
      lastOccurredAt: '2026-10-20T00:00:00.000Z',
      remedy: '改 .env 后先重启服务，再读日志验证',
    },
  }),
  memory({
    id: 'mem_c09',
    kind: 'correction',
    title: '纠错：评审里不要贴大截图',
    content:
      '代码评审里贴大截图无法搜索；用文字描述 diff 与验证命令，截图只作补充。',
    tags: ['correction', 'review'],
    confidence: 0.8,
    correction: {
      status: 'active',
      severity: 'low',
      cause: 'review',
      enforcement: 'advise',
      occurrences: 1,
      firstOccurredAt: '2026-10-14T00:00:00.000Z',
      lastOccurredAt: '2026-10-14T00:00:00.000Z',
      remedy: '评审用文字描述 diff 与验证命令，截图只作补充',
    },
  }),
  memory({
    id: 'mem_c10',
    kind: 'correction',
    title: '纠错：提交信息不能只写“修复问题”',
    content:
      '提交信息必须写清动机与影响面；只写“修复问题”被要求重写。',
    tags: ['correction', 'git'],
    confidence: 0.8,
    correction: {
      status: 'active',
      severity: 'medium',
      cause: 'review',
      enforcement: 'require',
      occurrences: 1,
      firstOccurredAt: '2026-10-16T00:00:00.000Z',
      lastOccurredAt: '2026-10-16T00:00:00.000Z',
      remedy: '提交信息必须包含动机与影响面，禁止只写“修复问题”',
    },
  }),
  memory({
    id: 'mem_c11',
    kind: 'correction',
    title: '复犯：提交信息又写空描述（第三次）',
    content:
      '同一错误第三次发生：提交信息又只写“修复问题”，没有动机与影响面。复犯说明提交前要自查信息内容。',
    tags: ['correction', 'repeat', 'git'],
    confidence: 0.9,
    correction: {
      status: 'active',
      severity: 'high',
      cause: 'user',
      enforcement: 'block',
      occurrences: 3,
      firstOccurredAt: '2026-10-22T00:00:00.000Z',
      lastOccurredAt: '2026-10-22T00:00:00.000Z',
      remedy: '提交前自查提交信息是否写了动机与影响面',
    },
  }),

  
  memory({
    id: 'mem_x01',
    projectId: OTHER_PROJECT,
    kind: 'decision',
    title: '另一个项目的本地存储选择 SQLite',
    content:
      '该项目使用 SQLite 存业务数据，JSONL 只用于导出。与当前项目的本地历史存储选型没有关系。',
    tags: ['storage'],
    confidence: 0.9,
  }),
  memory({
    id: 'mem_x02',
    projectId: OTHER_PROJECT,
    kind: 'preference',
    title: '另一个项目要求英文回答',
    content: '该项目所有对外说明使用英文，不使用中文。',
    tags: ['preference'],
    confidence: 0.95,
  }),

  
  memory({
    id: 'mem_e01',
    kind: 'decision',
    title: '记忆检索曾计划引入向量数据库',
    content:
      '早期计划引入向量数据库做记忆检索，后来因为双写与打包成本放弃，改为内存倒排。',
    tags: ['memory'],
    confidence: 0.9,
    status: 'archived',
  }),
  memory({
    id: 'mem_e02',
    kind: 'risk',
    title: '临时方案：macOS 同时产出 ZIP',
    content: '临时让 macOS 同时产出 ZIP 以便手工下载，等更新器改完再恢复。',
    tags: ['release'],
    confidence: 0.9,
    expiresAt: '2026-01-01T00:00:00.000Z',
  }),
];

export interface MemoryQueryCase {
  id: string;
  query: string;
  group: EvalGroup;
  gold: string[];
  
  scope?: 'user';
  note?: string;
}

export const MEMORY_QUERIES: MemoryQueryCase[] = [
  
  { id: 'q01', group: 'zh-natural', query: '为什么不用关系型数据库存历史', gold: ['mem_001'] },
  { id: 'q02', group: 'zh-natural', query: '新增文件应该放在哪个目录', gold: ['mem_002'] },
  { id: 'q03', group: 'zh-natural', query: '测试文件放在哪里比较合适', gold: ['mem_005'] },
  { id: 'q04', group: 'zh-natural', query: '上下文压缩按什么预算来选', gold: ['mem_006'] },
  { id: 'q05', group: 'zh-natural', query: '谁负责写入业务元数据', gold: ['mem_007'] },
  { id: 'q06', group: 'zh-natural', query: '提交应该怎么拆分比较好', gold: ['mem_008'] },
  { id: 'q07', group: 'zh-natural', query: '沙箱里家目录为什么不对', gold: ['mem_010'] },
  { id: 'q08', group: 'zh-natural', query: '版本号从哪里读取才准确', gold: ['mem_011'] },
  { id: 'q09', group: 'zh-natural', query: '中文查询为什么总是搜不到', gold: ['mem_013'] },
  { id: 'q10', group: 'zh-natural', query: '前端要不要加说明文字', gold: ['mem_014'] },
  { id: 'q11', group: 'zh-natural', query: '小改动要不要跑全量构建', gold: ['mem_015'] },
  { id: 'q12', group: 'zh-natural', query: '合并任务在哪个工作树里做', gold: ['mem_016'] },
  { id: 'q13', group: 'zh-natural', query: '看板数据是实时的吗', gold: ['mem_017'] },
  { id: 'q14', group: 'zh-natural', query: '交付时怎么说明没有验证的部分', gold: ['mem_019'] },
  { id: 'q15', group: 'zh-natural', query: '长记忆为什么效果不好', gold: ['mem_024'] },
  { id: 'q16', group: 'zh-natural', query: '临时产物应该放哪里', gold: ['mem_025'] },
  { id: 'q17', group: 'zh-natural', query: '改动之前要先做什么', gold: ['mem_027'] },
  { id: 'q18', group: 'zh-natural', query: '大文件读不完怎么办', gold: ['mem_029'] },
  { id: 'q19', group: 'zh-natural', query: '沙箱能当作安全边界吗', gold: ['mem_030'] },
  { id: 'q20', group: 'zh-natural', query: '领域层能不能直接读文件', gold: ['mem_031'] },
  { id: 'q21', group: 'zh-natural', query: '工具授权能跨会话复用吗', gold: ['mem_033'] },
  { id: 'q22', group: 'zh-natural', query: '改算法之前要先准备什么', gold: ['mem_037'] },
  { id: 'q23', group: 'zh-natural', query: '历史记录支持全文搜索吗', gold: ['mem_038'] },
  { id: 'q24', group: 'zh-natural', query: '现在承诺语义检索了吗', gold: ['mem_039'] },

  
  { id: 'q25', group: 'zh-with-identifier', query: '为什么本地存储用 JSONL 而不是 SQLite', gold: ['mem_001'] },
  { id: 'q26', group: 'zh-with-identifier', query: 'macOS 打包为什么没有 ZIP', gold: ['mem_004'] },
  { id: 'q27', group: 'zh-with-identifier', query: '版本号必须改 .env.synax.version 吗', gold: ['mem_011'] },
  { id: 'q28', group: 'zh-with-identifier', query: '记忆检索要不要上向量数据库', gold: ['mem_012'] },
  { id: 'q29', group: 'zh-with-identifier', query: 'Windows 路径怎么拼接才对', gold: ['mem_021'] },
  { id: 'q30', group: 'zh-with-identifier', query: '组件颜色为什么要用 light-dark', gold: ['mem_020'] },
  { id: 'q31', group: 'zh-with-identifier', query: '界面文案要不要放进 i18n', gold: ['mem_026'] },
  { id: 'q32', group: 'zh-with-identifier', query: '推 main 之前要对比什么', gold: ['mem_028'] },

  
  { id: 'q33', group: 'identifier', query: 'metadata:memories', gold: ['mem_007'] },
  { id: 'q34', group: 'identifier', query: '.env.synax.version', gold: ['mem_011'] },
  { id: 'q35', group: 'identifier', query: 'countTokens', gold: ['mem_018'] },
  { id: 'q36', group: 'identifier', query: 'worktree', gold: ['mem_016'] },
  { id: 'q37', group: 'identifier', query: '.synax/tmp', gold: ['mem_025'] },
  { id: 'q38', group: 'identifier', query: 'skill.load', gold: ['mem_022'] },
  { id: 'q39', group: 'identifier', query: 'path.join', gold: ['mem_021'] },
  { id: 'q40', group: 'identifier', query: 'projectId', gold: ['mem_035'] },
  { id: 'q41', group: 'identifier', query: 'buildContext', gold: ['mem_023'] },
  { id: 'q42', group: 'identifier', query: 'light-dark', gold: ['mem_020'] },

  
  { id: 'q43', group: 'en', query: 'why jsonl instead of sqlite', gold: ['mem_001'] },
  { id: 'q44', group: 'en', query: 'does macos packaging produce a zip', gold: ['mem_004'] },
  { id: 'q45', group: 'en', query: 'who is the only metadata writer', gold: ['mem_007'] },
  { id: 'q46', group: 'cross-lingual', query: 'vector database for memory retrieval', gold: ['mem_012'] },
  { id: 'q47', group: 'cross-lingual', query: 'chinese substring recall problem', gold: ['mem_013'] },
  { id: 'q48', group: 'en', query: 'token budget for context compaction', gold: ['mem_006'] },
  { id: 'q49', group: 'en', query: 'worktree isolation for merges', gold: ['mem_016'] },
  { id: 'q50', group: 'en', query: 'version single source of truth', gold: ['mem_011'] },
  { id: 'q51', group: 'en', query: 'sandbox home directory rewrite', gold: ['mem_010'] },
  { id: 'q52', group: 'cross-lingual', query: 'unverified items in a handoff', gold: ['mem_019'] },
  { id: 'q63', group: 'en', query: 'bm25 memory ranking', gold: ['mem_012'] },
  { id: 'q64', group: 'en', query: 'project isolation for memories', gold: ['mem_035'] },

  
  { id: 'q53', group: 'mixed', query: 'bm25 还是 embedding 做记忆检索', gold: ['mem_012', 'mem_039'] },
  { id: 'q54', group: 'mixed', query: 'rust sidecar revision fence 怎么保证一致', gold: ['mem_007'] },
  { id: 'q55', group: 'mixed', query: 'tiktoken token 缓存 上界', gold: ['mem_018'] },
  { id: 'q56', group: 'mixed', query: 'JSONL 历史 没有 全文索引', gold: ['mem_038'] },
  { id: 'q57', group: 'mixed', query: 'macOS DMG 更新 校验', gold: ['mem_004'] },
  { id: 'q58', group: 'mixed', query: 'bigram 中文 召回', gold: ['mem_013'] },

  
  { id: 'q59', group: 'semantic', query: '我不想每次都重新告诉它用中文', gold: ['mem_003'] },
  { id: 'q60', group: 'semantic', query: '怎么保证每台机器上的发布编号一致', gold: ['mem_011'] },
  { id: 'q61', group: 'semantic', query: '讲过的规矩下次它还记得吗', gold: ['mem_035', 'mem_036'] },
  { id: 'q62', group: 'semantic', query: '写太长的笔记是不是没用', gold: ['mem_024'] },

  
  { id: 'q70', group: 'user-profile', query: '回复能不能短一点 十行以内', gold: ['mem_p01'], scope: 'user' },
  { id: 'q71', group: 'user-profile', query: '用什么包管理器装依赖 pnpm 还是 npm', gold: ['mem_p03'], scope: 'user' },
  { id: 'q72', group: 'user-profile', query: '我的 shell 是 zsh 吗 node 谁管', gold: ['mem_p02'], scope: 'user' },
  { id: 'q73', group: 'user-profile', query: '能不能自己 commit 提交', gold: ['mem_p04'], scope: 'user' },
  { id: 'q74', group: 'user-profile', query: '每一步都要我确认吗', gold: ['mem_p05'], scope: 'user' },
  { id: 'q75', group: 'user-profile', query: '界面文案用什么语言 标识符呢', gold: ['mem_p06'], scope: 'user' },
  { id: 'q76', group: 'user-profile', query: '我的时区是哪个', gold: ['mem_p07'], scope: 'user' },
  { id: 'q77', group: 'user-profile', query: '分支命名 前缀 feat fix', gold: ['mem_p08'], scope: 'user' },
  { id: 'q78', group: 'user-profile', query: '长文档 先摘要还是贴全文', gold: ['mem_p09'], scope: 'user' },
  { id: 'q79', group: 'user-profile', query: 'which package manager should I use for installs', gold: ['mem_p03'], scope: 'user' },
  { id: 'q80', group: 'user-profile', query: 'should I commit automatically after the change', gold: ['mem_p04'], scope: 'user' },
  { id: 'q81', group: 'user-profile', query: 'what timezone is the user in', gold: ['mem_p07'], scope: 'user' },
  { id: 'q83', group: 'user-profile', query: 'long document handling summary first', gold: ['mem_p09'], scope: 'user' },
  { id: 'q84', group: 'user-profile', query: '示例代码要带出处吗', gold: ['mem_p10'], scope: 'user' },
  { id: 'q85', group: 'user-profile', query: '工具权限被拒绝要怎么办', gold: ['mem_p11'], scope: 'user' },
  {
    id: 'q82',
    group: 'user-profile',
    query:
      '我想先确认几件事：回复要不要压到十行以内；分支是不是必须带 feat 前缀；界面文案能不能和英文混在同一个字符串里。',
    gold: ['mem_p01', 'mem_p08', 'mem_p06'],
    scope: 'user',
  },

  
  { id: 'q100', group: 'project-brief', query: '桌面端代码在哪个目录', gold: ['mem_b01'] },
  { id: 'q101', group: 'project-brief', query: '本地服务监听哪个端口', gold: ['mem_b02'] },
  { id: 'q102', group: 'project-brief', query: '运行时数据放在哪个根目录', gold: ['mem_b03'] },
  { id: 'q103', group: 'project-brief', query: 'memory 库的 JSONL 记录写在哪里', gold: ['mem_b04'] },
  { id: 'q104', group: 'project-brief', query: '单元测试用什么框架跑', gold: ['mem_b05'] },
  { id: 'q105', group: 'project-brief', query: 'Rust sidecar 怎么构建', gold: ['mem_b06'] },
  { id: 'q106', group: 'project-brief', query: '发布产物上传到哪个对象存储', gold: ['mem_b07'] },
  { id: 'q107', group: 'project-brief', query: '记忆注入预算多少 token 怎么改', gold: ['mem_b08'] },
  { id: 'q108', group: 'project-brief', query: 'CI 在什么分支上跑', gold: ['mem_b09'] },
  { id: 'q109', group: 'project-brief', query: 'where does the desktop client live', gold: ['mem_b01'] },
  { id: 'q110', group: 'project-brief', query: 'what port does the local server use', gold: ['mem_b02'] },
  { id: 'q111', group: 'project-brief', query: 'which test runner does the repo use', gold: ['mem_b05'] },
  {
    id: 'q112',
    group: 'project-brief',
    query:
      '我在做一次基线测量，需要知道：仓库的模块地图怎么分层、memory 的记录落在哪个路径、注入预算能不能通过配置文件覆盖。',
    gold: ['mem_b10', 'mem_b04', 'mem_b08'],
  },

  
  { id: 'q120', group: 'correction', query: 'client 为什么不能 import 后端实现模块', gold: ['mem_c01'] },
  { id: 'q121', group: 'correction', query: 'client 的 import 错误第二次发生了什么问题', gold: ['mem_c02'], note: 'repeat' },
  { id: 'q122', group: 'correction', query: '跑测试能不能先 stash 掉别人的改动', gold: ['mem_c03'] },
  { id: 'q123', group: 'correction', query: '类型检查该跑什么命令 不要全量 build', gold: ['mem_c04'] },
  { id: 'q124', group: 'correction', query: 'packages 里可以直接 import node:fs 吗', gold: ['mem_c05'] },
  { id: 'q125', group: 'correction', query: '改了接口契约还要同步哪里', gold: ['mem_c06'] },
  { id: 'q126', group: 'correction', query: '改完 .env 为什么本地服务没生效', gold: ['mem_c07'] },
  { id: 'q127', group: 'correction', query: '同一个 .env 忘记重启的错误又出现了', gold: ['mem_c08'], note: 'repeat' },
  { id: 'q128', group: 'correction', query: '代码评审里能不能贴大截图', gold: ['mem_c09'] },
  { id: 'q129', group: 'correction', query: '提交信息写“修复问题”行不行', gold: ['mem_c10'] },
  { id: 'q130', group: 'correction', query: '提交信息空描述第二次复犯', gold: ['mem_c11'], note: 'repeat' },
  { id: 'q131', group: 'correction', query: 'why can the client not import backend implementation', gold: ['mem_c01'] },
  { id: 'q132', group: 'correction', query: 'repeated client import error', gold: ['mem_c02'], note: 'repeat' },
  {
    id: 'q133',
    group: 'correction',
    query:
      '复盘一下最近几次被纠正的点：client 直接 import 后端实现、修改 .env 之后没有重启服务、还有提交信息只写“修复问题”。这三类是不是都复犯了？',
    gold: ['mem_c02', 'mem_c08', 'mem_c11'],
    note: 'repeat',
  },
];

export const EVAL_GROUPS: EvalGroup[] = [
  'zh-natural',
  'zh-with-identifier',
  'identifier',
  'en',
  'mixed',
  'user-profile',
  'project-brief',
  'correction',
  'cross-lingual',
  'semantic',
];

export function memoriesForProject(projectId: string): MemoryRecord[] {
  return MEMORY_FIXTURES.filter((m) => m.projectId === projectId);
}
