import { describe, it, expect } from "vitest";
import {
  buildConversationTimeline,
  buildUserMessageEntries,
} from "../buildConversationTimeline";
import type {
  AgentInteraction,
  AgentRun,
  AgentRunStep,
  AgentRuntimeMessage,
  AgentSession,
  ToolCallRecord,
} from "../../../adapters/transport/agentRuntime";

const SESSION_ID = "sess-1";
const RUN_ID = "run-1";
const STEP_ID = "step-1";

function makeStep(partial: Partial<AgentRunStep> = {}): AgentRunStep {
  return {
    id: STEP_ID,
    runId: RUN_ID,
    sessionId: SESSION_ID,
    index: 1,
    status: "completed",
    model: "test-model",
    startedAt: "2026-01-01T00:00:02.000Z",
    completedAt: "2026-01-01T00:00:05.000Z",
    finishReason: "tool-calls",
    metadata: {},
    ...partial,
  };
}

function makeRun(partial: Partial<AgentRun> = {}): AgentRun {
  return {
    id: RUN_ID,
    sessionId: SESSION_ID,
    status: "completed",
    startedAt: "2026-01-01T00:00:01.000Z",
    completedAt: "2026-01-01T00:00:06.000Z",
    triggerMessageId: "msg-user",
    currentStep: 1,
    stopReason: null,
    model: null,
    metadata: {},
    ...partial,
  };
}


function switchMessages(): AgentRuntimeMessage[] {
  return [
    makeMessage({
      id: "ask-gpt",
      runId: "run-gpt",
      content: "First",
      createdAt: "2026-01-01T00:00:01.000Z",
    }),
    makeMessage({
      id: "reply-gpt",
      runId: "run-gpt",
      stepId: "step-gpt",
      role: "assistant",
      content: "First answer",
      createdAt: "2026-01-01T00:00:03.000Z",
    }),
    makeMessage({
      id: "ask-deepseek",
      runId: "run-deepseek",
      content: "Continue",
      createdAt: "2026-01-01T00:00:10.000Z",
    }),
  ];
}

function makeMessage(
  partial: Partial<AgentRuntimeMessage>,
): AgentRuntimeMessage {
  return {
    id: "msg-user",
    sessionId: SESSION_ID,
    runId: RUN_ID,
    stepId: null,
    role: "user",
    content: "Fix the search module",
    metadata: {},
    createdAt: "2026-01-01T00:00:01.000Z",
    ...partial,
  };
}

describe("buildConversationTimeline", () => {
  it.each([true, false])("keeps fork replies visible in order before and after continuing (fold=%s)", (foldWorkRuns) => {
    const history = [
      makeMessage({ id: "ask", runId: null, content: "Original ask" }),
      ...["First reply", "Second reply"].map((content, index) => makeMessage({
        id: `fork-${index}`,
        role: "assistant",
        runId: null,
        content,
        metadata: { forkedFromMessageId: `original-${index}` },
        createdAt: `2026-01-01T00:00:0${index + 2}.000Z`,
      })),
    ];
    const build = (continued: boolean) => buildConversationTimeline(
      continued ? [makeRun()] : [],
      continued ? [makeStep({ startedAt: "2026-01-01T00:00:05.000Z" })] : [],
      [
        ...history,
        history[1],
        ...(continued ? [
          makeMessage({ id: "follow-up", createdAt: "2026-01-01T00:00:04.000Z" }),
          makeMessage({ id: "new-reply", role: "assistant", stepId: STEP_ID, content: "New reply", createdAt: "2026-01-01T00:00:06.000Z" }),
        ] : []),
      ], [], [], { foldWorkRuns },
    );
    for (const continued of [false, true]) {
      const timeline = build(continued);
      expect(timeline.map((entry) => entry.kind)).toEqual(
        continued ? ["user", "agent", "agent", "user", "agent"] : ["user", "agent", "agent"],
      );
      expect(timeline.flatMap((entry) => entry.kind === "agent" ? entry.turn.blocks : [])
        .filter((block) => block.type === "text").map((block) => block.content))
        .toEqual(continued ? ["First reply", "Second reply", "New reply"] : ["First reply", "Second reply"]);
      expect(build(continued)).toEqual(timeline);
    }
  });

  it("renders attachment-only fork replies without inventing a work log", () => {
    const contentParts = [{ type: "image" as const, assetId: "asset-image" }];
    const timeline = buildConversationTimeline([], [], [makeMessage({
      id: "fork-media", role: "assistant", runId: null, content: "", contentParts,
      metadata: { forkedFromMessageId: "original-media" },
    })], []);
    expect(timeline).toMatchObject([{ kind: "agent", turn: {
      blocks: [{ type: "media", messageId: "fork-media", parts: contentParts }],
    } }]);
  });

  it("does not expose non-reply fork messages or duplicate step-backed replies", () => {
    const hidden = [
      { role: "system" as const }, { role: "tool" as const },
      { metadata: { partial: true } }, { metadata: { type: "thinking" } },
      { metadata: { kind: "thought" } }, { metadata: { source: "artifact_publisher" } },
      { metadata: { source: "artifact_request" } }, { metadata: { source: "artifact_job" } },
      { content: " " },
    ].map((overrides, index) => makeMessage({
      role: "assistant", runId: null, content: "Hidden", ...overrides, id: `hidden-${index}`,
      metadata: { forkedFromMessageId: `original-${index}`, ...overrides.metadata },
    }));
    const reply = makeMessage({
      id: "linked", role: "assistant", stepId: STEP_ID, content: "Only once",
      metadata: { forkedFromMessageId: "original-linked" },
    });
    const timeline = buildConversationTimeline([makeRun()], [makeStep()], [...hidden, reply], []);
    expect(timeline).toMatchObject([{ kind: "agent", turn: { blocks: [{ type: "text", content: "Only once" }] } }]);
    expect(buildConversationTimeline([makeRun()], [makeStep()], [reply], [], [], { excludeStepId: STEP_ID })).toEqual([]);
  });

  it("does not reclassify a persisted live-step reply as an orphan", () => {
    const reply = makeMessage({
      id: "live-reply",
      role: "assistant",
      stepId: STEP_ID,
      content: "The answer is still streaming.",
      metadata: {},
    });
    expect(
      buildConversationTimeline(
        [makeRun({ status: "running" })],
        [makeStep({ status: "running", completedAt: null })],
        [reply],
        [],
        [],
        { excludeStepId: STEP_ID },
      ),
    ).toEqual([]);
  });

  it("does not duplicate replies parked in a completed live snapshot", () => {
    const reply = makeMessage({
      id: "parked-reply",
      role: "assistant",
      stepId: STEP_ID,
      content: "Already visible from the live snapshot.",
      metadata: {},
    });
    expect(
      buildConversationTimeline(
        [makeRun()],
        [],
        [reply],
        [],
        [],
        { excludeStepIds: [STEP_ID] },
      ),
    ).toEqual([]);
  });

  it("does not duplicate a run-level reply while its live run is parked", () => {
    const reply = makeMessage({
      id: "parked-run-reply",
      role: "assistant",
      stepId: null,
      content: "Run-level answer already visible.",
      metadata: {},
    });
    expect(
      buildConversationTimeline(
        [makeRun()],
        [],
        [reply],
        [],
        [],
        { excludeRunIds: [RUN_ID] },
      ),
    ).toEqual([]);
  });

  it("places user input before the linked agent turn", () => {
    const timeline = buildConversationTimeline(
      [makeRun()],
      [makeStep()],
      [
        makeMessage({
          id: "msg-user",
          metadata: { source: "turn_request" },
          createdAt: "2026-01-01T00:00:01.000Z",
        }),
        {
          id: "msg-assistant",
          sessionId: SESSION_ID,
          runId: RUN_ID,
          stepId: STEP_ID,
          role: "assistant",
          content: "I will inspect the code.",
          metadata: {},
          createdAt: "2026-01-01T00:00:03.000Z",
        },
      ],
      [],
    );

    expect(timeline.map((entry) => entry.kind)).toEqual(["user", "agent"]);
    if (timeline[0]?.kind === "user") {
      expect(timeline[0].content).toBe("Fix the search module");
    }
  });

  it("orders multiple user turns across runs", () => {
    const timeline = buildConversationTimeline(
      [
        makeRun({
          id: "run-1",
          triggerMessageId: "msg-1",
          startedAt: "2026-01-01T00:00:01.000Z",
        }),
        makeRun({
          id: "run-2",
          triggerMessageId: "msg-2",
          startedAt: "2026-01-01T00:00:10.000Z",
        }),
      ],
      [
        makeStep({
          id: "step-1",
          runId: "run-1",
          index: 1,
          startedAt: "2026-01-01T00:00:02.000Z",
        }),
        makeStep({
          id: "step-2",
          runId: "run-2",
          index: 1,
          startedAt: "2026-01-01T00:00:11.000Z",
        }),
      ],
      [
        makeMessage({
          id: "msg-1",
          content: "First ask",
          metadata: { source: "turn_request" },
          createdAt: "2026-01-01T00:00:01.000Z",
        }),
        makeMessage({
          id: "msg-2",
          content: "Follow up",
          metadata: { source: "turn_request" },
          createdAt: "2026-01-01T00:00:10.000Z",
        }),
      ],
      [],
    );

    
    expect(timeline.map((entry) => entry.kind)).toEqual([
      "user",
      "work_log",
      "user",
      "work_log",
    ]);
    if (timeline[2]?.kind === "user") {
      expect(timeline[2].content).toBe("Follow up");
    }
  });

  it("persists a model switch before the first reply from the new model", () => {
    const runs = [
      makeRun({ id: "run-gpt", triggerMessageId: "ask-gpt" }),
      makeRun({
        id: "run-deepseek",
        triggerMessageId: "ask-deepseek",
        startedAt: "2026-01-01T00:00:10.000Z",
      }),
    ];
    const steps = [
      makeStep({
        id: "step-gpt",
        runId: "run-gpt",
        model: "openai/gpt-6-astra",
      }),
      makeStep({
        id: "step-deepseek",
        runId: "run-deepseek",
        model: "openai/deepseek-v4-flash",
        startedAt: "2026-01-01T00:00:11.000Z",
      }),
    ];
    const messages = [
      makeMessage({
        id: "ask-gpt",
        runId: "run-gpt",
        content: "First",
        createdAt: "2026-01-01T00:00:01.000Z",
      }),
      makeMessage({
        id: "reply-gpt",
        runId: "run-gpt",
        stepId: "step-gpt",
        role: "assistant",
        content: "First answer",
        createdAt: "2026-01-01T00:00:03.000Z",
      }),
      makeMessage({
        id: "ask-deepseek",
        runId: "run-deepseek",
        content: "Continue",
        createdAt: "2026-01-01T00:00:10.000Z",
      }),
      makeMessage({
        id: "reply-deepseek",
        runId: "run-deepseek",
        stepId: "step-deepseek",
        role: "assistant",
        content: "Second answer",
        createdAt: "2026-01-01T00:00:12.000Z",
      }),
    ];

    const build = () =>
      buildConversationTimeline(runs, steps, messages, []);
    const timeline = build();

    expect(timeline.map((entry) => entry.kind)).toEqual([
      "user",
      "agent",
      "user",
      "model_switch",
      "agent",
    ]);
    expect(timeline[3]).toMatchObject({
      fromModel: "openai/gpt-6-astra",
      toModel: "openai/deepseek-v4-flash",
    });
    expect(build()[3]).toEqual(timeline[3]);
  });

  it("announces the switch as soon as the run is accepted", () => {
    const runs = [
      makeRun({
        id: "run-gpt",
        triggerMessageId: "ask-gpt",
        model: "openai/gpt-6-astra",
      }),
      makeRun({
        id: "run-deepseek",
        triggerMessageId: "ask-deepseek",
        model: "openai/deepseek-v4-flash",
        status: "running",
        completedAt: null,
        startedAt: "2026-01-01T00:00:10.000Z",
      }),
    ];
    const steps = [
      makeStep({
        id: "step-gpt",
        runId: "run-gpt",
        model: "openai/gpt-6-astra",
      }),
    ];
    const messages = switchMessages();

    const timeline = buildConversationTimeline(runs, steps, messages, []);

    expect(timeline.map((entry) => entry.kind)).toEqual([
      "user",
      "agent",
      "user",
      "model_switch",
    ]);
    expect(timeline[3]).toMatchObject({
      fromModel: "openai/gpt-6-astra",
      toModel: "openai/deepseek-v4-flash",
    });
  });

  it("keeps a single chip once the first step of that run lands", () => {
    const runs = [
      makeRun({
        id: "run-gpt",
        triggerMessageId: "ask-gpt",
        model: "openai/gpt-6-astra",
      }),
      makeRun({
        id: "run-deepseek",
        triggerMessageId: "ask-deepseek",
        model: "openai/deepseek-v4-flash",
        status: "running",
        completedAt: null,
        startedAt: "2026-01-01T00:00:10.000Z",
      }),
    ];
    const steps = [
      makeStep({
        id: "step-gpt",
        runId: "run-gpt",
        model: "openai/gpt-6-astra",
      }),
      makeStep({
        id: "step-deepseek",
        runId: "run-deepseek",
        model: "openai/deepseek-v4-flash",
        startedAt: "2026-01-01T00:00:10.000Z",
      }),
    ];

    const chips = buildConversationTimeline(
      runs,
      steps,
      switchMessages(),
      [],
    ).filter((entry) => entry.kind === "model_switch");

    expect(chips).toHaveLength(1);
    expect(chips[0]).toMatchObject({
      fromModel: "openai/gpt-6-astra",
      toModel: "openai/deepseek-v4-flash",
    });
  });

  it("restates the admitted model with the one the step actually ran", () => {
    const runs = [
      makeRun({
        id: "run-gpt",
        triggerMessageId: "ask-gpt",
        model: "openai/gpt-6-astra",
      }),
      makeRun({
        id: "run-deepseek",
        triggerMessageId: "ask-deepseek",
        model: "openai/deepseek-v4-flash",
        status: "running",
        completedAt: null,
        startedAt: "2026-01-01T00:00:10.000Z",
      }),
    ];
    const steps = [
      makeStep({
        id: "step-gpt",
        runId: "run-gpt",
        model: "openai/gpt-6-astra",
      }),
      makeStep({
        id: "step-deepseek",
        runId: "run-deepseek",
        model: "openai/deepseek-v4-flash-0715",
        startedAt: "2026-01-01T00:00:11.000Z",
      }),
    ];

    const chips = buildConversationTimeline(
      runs,
      steps,
      switchMessages(),
      [],
    ).filter((entry) => entry.kind === "model_switch");

    expect(chips).toHaveLength(1);
    expect(chips[0]).toMatchObject({
      fromModel: "openai/gpt-6-astra",
      toModel: "openai/deepseek-v4-flash-0715",
    });
  });

  it("does not chip when the run only spells the same model differently", () => {
    const runs = [
      makeRun({
        id: "run-gpt",
        triggerMessageId: "ask-gpt",
        model: "custom-api:gateway/deepseek-flash",
      }),
      makeRun({
        id: "run-deepseek",
        triggerMessageId: "ask-deepseek",
        model: "custom-api:gateway/deepseek-flash",
        startedAt: "2026-01-01T00:00:10.000Z",
      }),
    ];
    const steps = [
      makeStep({
        id: "step-gpt",
        runId: "run-gpt",
        model: "deepseek-flash",
      }),
      makeStep({
        id: "step-deepseek",
        runId: "run-deepseek",
        model: "deepseek-flash",
        startedAt: "2026-01-01T00:00:11.000Z",
      }),
    ];

    const chips = buildConversationTimeline(
      runs,
      steps,
      switchMessages(),
      [],
    ).filter((entry) => entry.kind === "model_switch");

    expect(chips).toEqual([]);
  });

  it("still chips a model change that happens inside a run", () => {
    const runs = [
      makeRun({
        id: "run-gpt",
        triggerMessageId: "ask-gpt",
        model: "openai/gpt-6-astra",
      }),
      makeRun({
        id: "run-deepseek",
        triggerMessageId: "ask-deepseek",
        model: "openai/deepseek-v4-flash",
        startedAt: "2026-01-01T00:00:10.000Z",
      }),
    ];
    const steps = [
      makeStep({
        id: "step-gpt",
        runId: "run-gpt",
        model: "openai/gpt-6-astra",
      }),
      makeStep({
        id: "step-deepseek",
        runId: "run-deepseek",
        model: "openai/deepseek-v4-flash",
        startedAt: "2026-01-01T00:00:11.000Z",
      }),
      makeStep({
        id: "step-deepseek-retry",
        runId: "run-deepseek",
        model: "openai/deepseek-v4-flash-0715",
        startedAt: "2026-01-01T00:00:12.000Z",
      }),
    ];
    const messages = [
      ...switchMessages(),
      makeMessage({
        id: "reply-deepseek",
        runId: "run-deepseek",
        stepId: "step-deepseek-retry",
        role: "assistant",
        content: "Second answer",
        createdAt: "2026-01-01T00:00:13.000Z",
      }),
    ];

    const chips = buildConversationTimeline(
      runs,
      steps,
      messages,
      [],
    ).filter((entry) => entry.kind === "model_switch");

    expect(chips).toMatchObject([
      {
        fromModel: "openai/gpt-6-astra",
        toModel: "openai/deepseek-v4-flash",
      },
      {
        fromModel: "openai/deepseek-v4-flash",
        toModel: "openai/deepseek-v4-flash-0715",
      },
    ]);
  });

  it("falls back to timestamp ordering when runs are missing", () => {
    const timeline = buildConversationTimeline(
      [],
      [makeStep()],
      [
        makeMessage({
          id: "msg-user",
          metadata: { source: "turn_request" },
          createdAt: "2026-01-01T00:00:01.000Z",
        }),
      ],
      [],
    );

    expect(timeline.map((entry) => entry.kind)).toEqual(["user", "work_log"]);
  });

  it("excludes session_prompt user messages from the timeline", () => {
    const timeline = buildConversationTimeline(
      [makeRun({ triggerMessageId: "msg-prompt" })],
      [makeStep()],
      [
        makeMessage({
          id: "msg-prompt",
          content: "You are a helpful coding agent.",
          metadata: { source: "session_prompt" },
          createdAt: "2026-01-01T00:00:01.000Z",
        }),
      ],
      [],
    );

    expect(timeline.map((entry) => entry.kind)).toEqual(["work_log"]);
  });
});

describe("buildUserMessageEntries", () => {
  it("returns only turn_request user messages in order", () => {
    const entries = buildUserMessageEntries([
      makeMessage({
        id: "msg-prompt",
        content: "System instructions",
        metadata: { source: "session_prompt" },
        createdAt: "2026-01-01T00:00:01.000Z",
      }),
      makeMessage({
        id: "msg-1",
        content: "First ask",
        metadata: { source: "turn_request" },
        createdAt: "2026-01-01T00:00:02.000Z",
      }),
      makeMessage({
        id: "msg-2",
        content: "Follow up",
        metadata: { source: "turn_request" },
        createdAt: "2026-01-01T00:00:10.000Z",
      }),
    ]);

    expect(entries.map((entry) => entry.id)).toEqual(["msg-1", "msg-2"]);
    expect(entries[1]?.label).toBe("Follow up");
  });

  it("carries the turn references with the user message that selected them", () => {
    const entries = buildUserMessageEntries([
      makeMessage({
        id: "msg-1",
        content: "Review the parser",
        metadata: {
          source: "turn_request",
          references: [
            { kind: "skill", id: "code-review", label: "Code review" },
            { kind: "mcp", id: "mcp-1" },
            { kind: "teleport", id: "unknown-kind" },
            { kind: "skill", id: "code-review", label: "Code review" },
          ],
        },
        createdAt: "2026-01-01T00:00:02.000Z",
      }),
      makeMessage({
        id: "msg-2",
        content: "No references here",
        metadata: { source: "turn_request" },
        createdAt: "2026-01-01T00:00:03.000Z",
      }),
    ]);

    expect(entries[0]?.references).toEqual([
      { kind: "skill", id: "code-review", label: "Code review" },
      { kind: "mcp", id: "mcp-1" },
    ]);
    expect(entries[1]?.references).toBeUndefined();
  });

  it.each(["userPrompt", "goalContent"])(
    "includes %s as the first user bubble when initial run used session_prompt",
    (field) => {
      const session: AgentSession = {
        id: SESSION_ID,
        projectId: "proj-1",
        parentSessionId: null,
        childSessionIds: [],
        nodeId: null,
        profileId: "goal",
        status: "completed",
        title: "你好",
        prompt: "Long built system prompt for the agent.",
        contextSnapshotId: null,
        thinkingMode: "standard",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:05.000Z",
        completedAt: "2026-01-01T00:00:05.000Z",
        resultSummary: null,
        blockedReason: null,
        skillIds: [],
        activeRunId: null,
        pendingResumeToken: null,
        model: null,
        sessionMetadata: {
          [field]: "你好",
          source: field === "userPrompt" ? "agent-dock" : "goal-dock",
        },
      };

      const entries = buildUserMessageEntries(
        [
          makeMessage({
            id: "msg-prompt",
            content: session.prompt,
            metadata: { source: "session_prompt" },
            createdAt: "2026-01-01T00:00:01.000Z",
          }),
        ],
        session,
      );

      expect(entries).toHaveLength(1);
      expect(entries[0]?.content).toBe("你好");
      expect(entries[0]?.id).toBe("user-input-sess-1");
    },
  );

  const sessionWithPrompt = (prompt: string): AgentSession => ({
    id: SESSION_ID,
    projectId: "proj-1",
    parentSessionId: null,
    childSessionIds: [],
    nodeId: null,
    profileId: "synax",
    status: "completed",
    title: "会话体积分析",
    prompt,
    contextSnapshotId: null,
    thinkingMode: "standard",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:05.000Z",
    completedAt: "2026-01-01T00:00:05.000Z",
    resultSummary: null,
    blockedReason: null,
    skillIds: [],
    activeRunId: null,
    pendingResumeToken: null,
    model: null,
    sessionMetadata: { userPrompt: prompt, source: "session-page" },
  });

  it("keeps one bubble when a shortcut's procedure rides along with the message", () => {
    const typed = "/tmp/session.jsonl\n\n分析一下这个会话为什么占了这么大的空间";
    const procedure = "# 可视化图解（执行规程）\n\n本规程作为文本附件随本条消息发送。";
    const entries = buildUserMessageEntries(
      [
        makeMessage({
          id: "msg-1",
          
          content: `${typed}\n${procedure}`,
          contentParts: [
            { type: "text", text: typed },
            { type: "text", text: procedure, attachmentName: "可视化图解.md", quickActionId: "visual-explainer" },
          ],
          metadata: { source: "turn_request" },
          createdAt: "2026-01-01T00:00:02.000Z",
        }),
      ],
      sessionWithPrompt(typed),
    );

    expect(entries).toHaveLength(1);
    expect(entries[0]?.id).toBe("msg-1");
    expect(entries[0]?.content).toBe(typed);
  });

  it("keeps one bubble when the prompt itself was a shortcut procedure", () => {
    const procedure = "# 理解项目（执行规程）\n\n本规程作为文本附件随本条消息发送。";
    const entries = buildUserMessageEntries(
      [
        makeMessage({
          id: "msg-1",
          content: procedure,
          contentParts: [
            { type: "text", text: procedure, attachmentName: "理解项目.md", quickActionId: "project-onboarding" },
          ],
          metadata: { source: "turn_request" },
          createdAt: "2026-01-01T00:00:02.000Z",
        }),
      ],
      sessionWithPrompt(procedure),
    );

    expect(entries).toHaveLength(1);
    expect(entries[0]?.id).toBe("msg-1");
  });
});

describe("inline interactions", () => {
  const interaction: AgentInteraction = {
    id: "ask-1",
    sessionId: SESSION_ID,
    runId: RUN_ID,
    stepId: STEP_ID,
    toolCallId: "ask-call",
    kind: "clarification",
    revision: 1,
    status: "answered",
    request: {
      title: "Which scope?",
      questions: [{ id: "scope", type: "text", label: "Scope" }],
    },
    response: { action: "submit", revision: 1, answers: { scope: "Frontend" } },
    createdAt: "2026-01-01T00:00:03.000Z",
    resolvedAt: "2026-01-01T00:00:04.000Z",
  };
  it.each([true, false])(
    "keeps a question and its answer at the original step with foldWorkRuns=%s",
    (foldWorkRuns) => {
      const entries = buildConversationTimeline(
        [makeRun()],
        [
          makeStep(),
          makeStep({
            id: "step-2",
            index: 2,
            startedAt: "2026-01-01T00:00:04.000Z",
          }),
        ],
        [
          makeMessage({
            id: "ask",
            role: "assistant",
            stepId: STEP_ID,
            content: "Let us choose the scope.",
          }),
          makeMessage({
            id: "next",
            role: "assistant",
            stepId: "step-2",
            content: "Proceeding with frontend.",
          }),
        ],
        [],
        [],
        { foldWorkRuns, interactions: [interaction] },
      );
      const index = entries.findIndex((entry) => entry.kind === "interaction");
      expect(index).toBeGreaterThan(0);
      expect(entries[index]).toMatchObject({
        interaction: { response: { answers: { scope: "Frontend" } } },
      });
      expect(
        entries
          .slice(index + 1)
          .some(
            (entry) => entry.kind === "agent" && entry.turn.stepId === "step-2",
          ),
      ).toBe(true);
      expect(
        entries.filter((entry) => entry.kind === "interaction"),
      ).toHaveLength(1);
    },
  );
  it("renders a durable pending question even before the step snapshot arrives", () => {
    const entries = buildConversationTimeline([], [], [], [], [], {
      interactions: [{ ...interaction, status: "pending", response: null }],
    });
    expect(entries).toHaveLength(1);
    expect(entries[0].kind).toBe("interaction");
  });
});

describe("historical replies whose bounded window omitted their step", () => {
  const assistant = (partial: Partial<AgentRuntimeMessage> = {}) =>
    makeMessage({
      id: "msg-answer",
      role: "assistant",
      stepId: STEP_ID,
      content: "Saved historical answer",
      createdAt: "2026-01-01T00:00:06.000Z",
      ...partial,
    });
  const textOf = (entries: ReturnType<typeof buildConversationTimeline>) =>
    entries.flatMap((entry) =>
      entry.kind === "agent"
        ? entry.turn.blocks.flatMap((block) =>
            block.type === "text" ? [block.content] : [],
          )
        : [],
    );

  it("keeps an assistant reply whose step is missing from the loaded window", () => {
    const entries = buildConversationTimeline(
      [makeRun()],
      [],
      [assistant()],
      [],
      [],
      { foldWorkRuns: false },
    );
    expect(textOf(entries)).toEqual(["Saved historical answer"]);
  });

  it("keeps a stepless assistant reply whose run has no loaded step", () => {
    const entries = buildConversationTimeline(
      [makeRun()],
      [],
      [assistant({ stepId: null })],
      [],
      [],
      { foldWorkRuns: false },
    );
    expect(textOf(entries)).toEqual(["Saved historical answer"]);
  });

  it("still renders the reply through its step when the step is loaded", () => {
    const entries = buildConversationTimeline(
      [makeRun()],
      [makeStep()],
      [assistant()],
      [],
      [],
      { foldWorkRuns: false },
    );
    expect(textOf(entries)).toEqual(["Saved historical answer"]);
    expect(entries).toHaveLength(1);
  });

  it("does not duplicate a reply that is both step-backed and repeat-paged", () => {
    const entries = buildConversationTimeline(
      [makeRun()],
      [makeStep()],
      [assistant(), assistant()],
      [],
      [],
      { foldWorkRuns: false },
    );
    expect(textOf(entries)).toEqual(["Saved historical answer"]);
  });
});


describe("background command receipts in history", () => {
  it.each([true, false])("never turns a receipt into a reply when steps are missing (fold=%s)", (foldWorkRuns) => {
    const receipt = makeMessage({
      id: "command-completion:tc-1", role: "assistant", stepId: null,
      content: 'Background command completion (untrusted output data):\n{"status":"completed"}',
      metadata: { source: "command_completion", commandTaskId: "tc-1" },
    });
    const answer = makeMessage({ id: "answer", role: "assistant", content: "Build investigated" });
    for (const steps of [[], [makeStep()]]) {
      const timeline = buildConversationTimeline([makeRun()], steps, [receipt, answer], [], [], { foldWorkRuns });
      const blocks = timeline.flatMap(entry => entry.kind === "agent" ? entry.turn.blocks : entry.kind === "work_log" ? entry.turns.flatMap(turn => turn.blocks) : []);
      expect(blocks.filter(block => block.type === "text").map(block => block.content)).toEqual(["Build investigated"]);
      expect(JSON.stringify(timeline)).not.toContain("Background command completion");
    }
    expect(buildConversationTimeline([], [], [receipt], [])).toEqual([]);
  });
});

describe("a run stopped after its last commentary", () => {
  const run1 = makeRun({ id: "run-1", status: "interrupted", startedAt: "2026-01-01T00:00:01.000Z", completedAt: "2026-01-01T00:00:20.000Z" });
  const steps = [
    makeStep({ id: "s1", runId: "run-1", index: 1, startedAt: "2026-01-01T00:00:02.000Z", completedAt: "2026-01-01T00:00:05.000Z" }),
    makeStep({ id: "s2", runId: "run-1", index: 2, startedAt: "2026-01-01T00:00:05.000Z", completedAt: "2026-01-01T00:00:08.000Z" }),
    makeStep({ id: "s3", runId: "run-1", index: 3, status: "interrupted", startedAt: "2026-01-01T00:00:08.000Z", completedAt: "2026-01-01T00:00:20.000Z" }),
  ];
  const messages = [
    makeMessage({ id: "ask", runId: "run-1", content: "Redesign it", createdAt: "2026-01-01T00:00:01.000Z" }),
    makeMessage({ id: "m1", role: "assistant", runId: "run-1", stepId: "s1", content: "", metadata: { thought: "Looking around" }, createdAt: "2026-01-01T00:00:04.000Z" }),
    makeMessage({ id: "m2", role: "assistant", runId: "run-1", stepId: "s2", content: "Checking the design tokens.", createdAt: "2026-01-01T00:00:07.000Z" }),
    makeMessage({ id: "m3", role: "assistant", runId: "run-1", stepId: "s3", content: "", metadata: { partial: true, thought: "Half a thought" }, createdAt: "2026-01-01T00:00:20.000Z" }),
    makeMessage({ id: "forced", runId: "run-2", content: "Start over", createdAt: "2026-01-01T00:00:21.000Z" }),
  ];

  it("keeps an interrupted run's steps in place instead of folding them", () => {
    
    const timeline = buildConversationTimeline([run1], steps, messages, []);
    expect(timeline.map((entry) => entry.kind)).toEqual(["user", "agent", "agent", "agent", "user"]);
  });

  it("folds the stopped step into the work log once its run completes", () => {
    const timeline = buildConversationTimeline([{ ...run1, status: "completed" }], steps, messages, []);
    expect(timeline.map((entry) => entry.kind)).toEqual(["user", "work_log", "agent", "user"]);
    const log = timeline[1];
    if (log.kind !== "work_log") throw new Error("expected a work log");
    expect(log.turns.map((turn) => turn.stepId)).toEqual(["s1", "s3"]);
    expect(log.stats.elapsedMs).toBe(18_000);
  });

  it("keeps a later run's process in its own row after the answer", () => {
    const run2 = makeRun({ id: "run-2", startedAt: "2026-01-01T00:00:21.000Z", completedAt: "2026-01-01T00:00:25.000Z" });
    const continuation = makeStep({ id: "c1", runId: "run-2", index: 1, startedAt: "2026-01-01T00:00:22.000Z", completedAt: "2026-01-01T00:00:25.000Z" });
    const toolCall: ToolCallRecord = {
      id: "tc-1", sessionId: SESSION_ID, runId: "run-2", stepId: "c1", toolId: "bash", category: "shell",
      mutability: "read", inputSummary: "ls", outputSummary: "ok", status: "completed",
      startedAt: "2026-01-01T00:00:23.000Z", endedAt: "2026-01-01T00:00:24.000Z", error: null,
    };
    const timeline = buildConversationTimeline(
      [{ ...run1, status: "completed" }, run2],
      [steps[0], steps[1], continuation],
      messages.filter((message) => message.id !== "m3" && message.id !== "forced"),
      [toolCall],
    );
    expect(timeline.map((entry) => entry.kind)).toEqual(["user", "work_log", "agent", "work_log"]);
  });
});

describe("delegation cards outside folded work logs", () => {
  const child = {
    id: "child-delegated",
    projectId: "project",
    parentSessionId: SESSION_ID,
    childSessionIds: [],
    nodeId: null,
    profileId: "subagent",
    status: "running",
    title: "",
    prompt: "Investigate super mode services",
    contextSnapshotId: null,
    thinkingMode: "standard",
    createdAt: "2026-01-01T00:00:03.000Z",
    updatedAt: "2026-01-01T00:00:03.000Z",
    completedAt: null,
    resultSummary: null,
    blockedReason: null,
    skillIds: [],
    activeRunId: null,
    pendingResumeToken: null,
    model: "test-model",
    sessionMetadata: { subagentName: "后端", roleName: "研究员" },
  } as unknown as AgentSession;
  const delegation: ToolCallRecord = {
    id: "call-delegate",
    sessionId: SESSION_ID,
    runId: RUN_ID,
    stepId: "step-process",
    toolId: "subagent.delegate",
    category: "task",
    mutability: "task",
    inputSummary: "Investigate super mode services",
    outputSummary: null,
    status: "running",
    startedAt: "2026-01-01T00:00:03.000Z",
    endedAt: null,
    error: null,
    inputRef: { prompt: "Investigate super mode services" },
  } as ToolCallRecord;
  const processStep = makeStep({
    id: "step-process",
    index: 1,
    startedAt: "2026-01-01T00:00:02.000Z",
    completedAt: "2026-01-01T00:00:05.000Z",
    finishReason: "tool-calls",
  });

  it("keeps the card visible at the end of the round after a text answer", () => {
    const answerStep = makeStep({
      id: "step-answer",
      index: 2,
      startedAt: "2026-01-01T00:00:06.000Z",
      completedAt: "2026-01-01T00:00:07.000Z",
      finishReason: "stop",
    });
    const timeline = buildConversationTimeline(
      [makeRun()],
      [processStep, answerStep],
      [
        makeMessage({
          id: "ask",
          metadata: { source: "turn_request" },
          createdAt: "2026-01-01T00:00:01.000Z",
        }),
        makeMessage({
          id: "answer",
          role: "assistant",
          stepId: answerStep.id,
          content: "Delegated to the backend agent.",
          createdAt: "2026-01-01T00:00:07.000Z",
        }),
      ],
      [delegation],
      [child],
    );

    expect(timeline.map((entry) => entry.kind)).toEqual([
      "user",
      "work_log",
      "delegations",
      "agent",
    ]);
    const log = timeline[1];
    if (log.kind !== "work_log") throw new Error("expected a work log");
    expect(
      log.turns
        .flatMap((turn) => turn.blocks)
        .some(
          (block) =>
            block.type === "sub_session" ||
            block.type === "sub_session_pending",
        ),
    ).toBe(false);
    const cards = timeline[2];
    if (cards.kind !== "delegations") throw new Error("expected delegations");
    expect(cards.blocks).toHaveLength(1);
    expect(cards.blocks[0]).toMatchObject({
      type: "sub_session",
      session: { id: child.id },
    });
  });

  it("still renders the card when the round has no text answer", () => {
    const timeline = buildConversationTimeline(
      [makeRun()],
      [processStep],
      [
        makeMessage({
          id: "ask",
          metadata: { source: "turn_request" },
          createdAt: "2026-01-01T00:00:01.000Z",
        }),
      ],
      [delegation],
      [child],
    );

    expect(timeline.map((entry) => entry.kind)).toEqual([
      "user",
      "work_log",
      "delegations",
    ]);
    expect(timeline[2]).toMatchObject({
      kind: "delegations",
      blocks: [expect.objectContaining({ type: "sub_session" })],
    });
  });
});

describe("a hidden follow-up run keeps the previous reply actionable", () => {
  it("marks the previous run's answer while the next run is still streaming", () => {
    const runs = [
      makeRun({ id: "run-1", status: "completed" }),
      makeRun({
        id: "run-2",
        status: "running",
        startedAt: "2026-01-01T00:00:10.000Z",
        completedAt: null,
      }),
    ];
    const steps = [
      makeStep({ id: "step-1", runId: "run-1", index: 1, status: "completed" }),
      makeStep({
        id: "step-2",
        runId: "run-2",
        index: 2,
        status: "running",
        startedAt: "2026-01-01T00:00:11.000Z",
        completedAt: null,
      }),
    ];
    const messages = [
      makeMessage({
        id: "reply-1",
        runId: "run-1",
        stepId: "step-1",
        role: "assistant",
        content: "done",
        createdAt: "2026-01-01T00:00:03.000Z",
      }),
      makeMessage({
        id: "reply-2",
        runId: "run-2",
        stepId: "step-2",
        role: "assistant",
        content: "working",
        createdAt: "2026-01-01T00:00:12.000Z",
      }),
    ];
    const timeline = buildConversationTimeline(
      runs,
      steps,
      messages,
      [],
      [],
      { foldWorkRuns: true },
    );
    const reply = timeline.find(
      (entry) => entry.kind === "agent" && entry.finalReply,
    );
    expect(reply?.kind === "agent" ? reply.turn.stepId : null).toBe("step-1");
  });
});
