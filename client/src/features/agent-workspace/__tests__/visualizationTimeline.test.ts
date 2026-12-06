import { expect, it } from "vitest";
import {
  autoExpandedPreviewIds,
  buildConversationTimeline,
  pinnedPreviewEntryIds,
} from "../buildConversationTimeline";
import { buildInterleavedTurns } from "../buildInterleavedTurns";
import { estimateEntryHeight } from "../TimelineLazyEntry";
import {
  hideVisualizationSource,
  visualizationReplyParts,
} from "../visualizationTranscript";
import type {
  AgentRuntimeMessage,
  AgentRunStep,
  AgentSession,
} from "../../../adapters/transport/agentRuntime";
const fence = "```synax-visualize\n<button>Demo</button>\n```";
const content = `Before\n${fence}\nAfter`;
const visualization = {
  id: "m:abc",
  html: "<button>Demo</button>",
  start: 7,
  end: 7 + fence.length,
};
const message: AgentRuntimeMessage = {
  id: "m",
  sessionId: "s",
  runId: "r",
  stepId: "step",
  role: "assistant",
  content,
  metadata: { source: "inline_visualization", visualization },
  createdAt: "2026-09-22T12:00:00Z",
};
const step: AgentRunStep = {
  id: "step",
  runId: "r",
  sessionId: "s",
  index: 1,
  status: "completed",
  model: null,
  startedAt: message.createdAt,
  completedAt: message.createdAt,
  finishReason: "end_turn",
  metadata: {},
};

it("loads saved visual replies when bounded history omitted their metadata", () => {
  for (const projectedContent of [content, "Before\n[交互预览]\nAfter"]) {
    const projected = { ...message, content: projectedContent, metadata: {},
      historyProjection: { omittedFields: ["metadata"] } };
    expect(visualizationReplyParts(projected)).toEqual([{
      type: "visualization", messageId: message.id,
      reference: { id: "history:s:m", historyMessage: projected },
    }]);
  }
  const truncated = { ...message, content: "Truncated introduction", metadata: {},
    historyProjection: { omittedFields: ["content", "metadata"] } };
  expect(visualizationReplyParts(truncated)[0].type).toBe("visualization");
  expect(visualizationReplyParts({ ...truncated, role: "user" })[0].type).toBe("text");
  expect(visualizationReplyParts({ ...truncated, metadata: { partial: true } })[0].type).toBe("text");
});

it("requests a saved snapshot for native replies with a declaration but no preview metadata", () => {
  const old = { ...message, metadata: { engine: "rust" } };
  expect(visualizationReplyParts(old)[0]).toMatchObject({
    type: "visualization", reference: { historyMessage: old },
  });
  expect(visualizationReplyParts(old, { loadMissing: false })[0].type).toBe("text");
  expect(visualizationReplyParts({ ...old, metadata: { partial: true } })[0].type).toBe("text");
  expect(visualizationReplyParts({ ...old, content: `\`\`\`text\n${content}\n\`\`\`` })[0].type).toBe("text");
});

it("keeps text → preview → text together outside a folded work log, without duplicate cards", () => {
  const entries = buildConversationTimeline(
    [],
    [step],
    [message, message],
    [],
    [],
    { foldWorkRuns: true },
  );
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({
    kind: "agent",
    turn: {
      blocks: [
        { type: "text", content: "Before\n" },
        {
          type: "visualization",
          reference: { id: visualization.id, html: visualization.html },
        },
        { type: "text", content: "\nAfter" },
      ],
    },
  });
  expect(buildInterleavedTurns([step], [], [message])[0].blocks).toHaveLength(
    3,
  );
});
it("keeps preview-only and orphan completion replies visible", () => {
  const only = {
    ...message,
    content: fence,
    metadata: {
      ...message.metadata,
      visualization: { ...visualization, start: 0, end: fence.length },
    },
  };
  for (const steps of [[], [step]]) {
    const entries = buildConversationTimeline([], steps, [only, only], []);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      kind: "agent",
      turn: { blocks: [{ type: "visualization" }] },
    });
  }
});
it("preserves every visual reply before a goal continuation", () => {
  const next = {
    ...message,
    id: "next",
    stepId: "step2",
    createdAt: "2026-09-22T12:00:01Z",
    metadata: {
      ...message.metadata,
      visualization: { ...visualization, id: "next:hash" },
    },
  };
  const entries = buildConversationTimeline(
    [],
    [step, { ...step, id: "step2", index: 2, startedAt: next.createdAt }],
    [message, next],
    [],
  );
  expect(entries.filter((e) => e.kind === "agent")).toHaveLength(2);
});

it("pins the rows that own a live preview and nothing else", () => {
  const entries = buildConversationTimeline([], [step], [message], [], []);
  expect(entries).toHaveLength(1);
  expect(pinnedPreviewEntryIds(entries)).toEqual(new Set([entries[0].id]));
  
  expect(estimateEntryHeight(entries[0])).toBeGreaterThan(300);
  expect(
    pinnedPreviewEntryIds(entries.filter((entry) => entry.kind !== "agent")),
  ).toEqual(new Set());
});

it("mounts frames only for the newest reply's previews", () => {
  const older = {
    ...message,
    id: "older",
    metadata: {
      ...message.metadata,
      visualization: { ...visualization, id: "older:hash" },
    },
  };
  const newer = {
    ...message,
    id: "newer",
    stepId: "step2",
    createdAt: "2026-09-22T12:00:02Z",
    metadata: {
      ...message.metadata,
      visualization: { ...visualization, id: "newer:hash" },
    },
  };
  const secondStep = { ...step, id: "step2", index: 2, startedAt: newer.createdAt };
  const entries = buildConversationTimeline([], [step, secondStep], [older, newer], []);

  expect(autoExpandedPreviewIds(entries)).toEqual(new Set(["newer:hash"]));
});

it("keeps only the newest preview once a reply carries more than two", () => {
  const content = "[交互预览][交互预览][交互预览]";
  const multi = {
    ...message,
    id: "multi",
    stepId: "step3",
    content,
    createdAt: "2026-09-22T12:00:03Z",
    metadata: {
      purpose: "work_result",
      visualizations: [
        { id: "p1", html: "<b>1</b>", start: 0, end: 6 },
        { id: "p2", html: "<b>2</b>", start: 6, end: 12 },
        { id: "p3", html: "<b>3</b>", start: 12, end: 18 },
      ],
    },
  };
  const thirdStep = { ...step, id: "step3", index: 3, startedAt: multi.createdAt };
  const entries = buildConversationTimeline([], [thirdStep], [multi], []);

  expect(autoExpandedPreviewIds(entries)).toEqual(new Set(["p3"]));
});
it("ignores user/legacy/partial/malformed metadata and scopes the active session", () => {
  const rendered = (m: AgentRuntimeMessage) =>
    visualizationReplyParts(m).filter((p) => p.type === "visualization");
  expect(rendered({ ...message, role: "user" })).toEqual([]);
  expect(
    rendered({
      ...message,
      metadata: {
        source: "interactive_prototype",
        prototypes: [visualization],
      },
    }),
  ).toEqual([]);
  expect(
    rendered({ ...message, metadata: { ...message.metadata, partial: true } }),
  ).toEqual([]);
  expect(
    rendered({
      ...message,
      metadata: {
        source: "inline_visualization",
        visualization: { ...visualization, end: content.length + 1 },
      },
    }),
  ).toEqual([]);
  expect(
    buildConversationTimeline([], [], [message], [], [], {
      session: { id: "other" } as AgentSession,
    }),
  ).toEqual([]);
});
it("hides streaming source but never interprets nested examples or ordinary HTML", () => {
  expect(
    hideVisualizationSource(
      "Before\n```synax-visualize\n<button>unfinished",
      true,
    ),
  ).toBe("Before\n正在生成交互预览…");
  expect(
    hideVisualizationSource("```html\n<button>Sample</button>\n```"),
  ).toContain("<button>");
  const quoted = fence
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  expect(hideVisualizationSource(quoted)).toBe(quoted);
});

it("projects a real visualize file reference in place without showing its control characters", () => {
  const reference =
    'visualize{"path":"/workspace/navbar-demo.html","mode":"wide","title":"导航栏"}';
  const parts = visualizationReplyParts({
    ...message,
    content: `Before\n${reference}\nAfter`,
    metadata: {
      source: "inline_visualization",
      visualization: {
        id: "real-ref",
        html: "<button>Work</button>",
        title: "导航栏",
        mode: "wide",
        start: 7,
        end: 7 + reference.length,
      },
    },
  });
  expect(parts.map((p) => p.type)).toEqual(["text", "visualization", "text"]);
  expect(parts[1]).toMatchObject({
    reference: { title: "导航栏", mode: "wide", html: "<button>Work</button>" },
  });
  expect(hideVisualizationSource(reference, true)).toBe("正在生成交互预览…");
  expect(
    hideVisualizationSource("```text\n" + reference + "\n```", true),
  ).toContain(reference);
});

it("renders multiple persisted visualizations from a goal final summary", () => {
  const marker = "[交互预览]";
  const content = `目标已完成\n\n${marker}\n\n${marker}`;
  const firstStart = content.indexOf(marker);
  const secondStart = content.indexOf(marker, firstStart + marker.length);
  const parts = visualizationReplyParts({
    ...message,
    content,
    metadata: {
      purpose: "work_result",
      visualizations: [
        { id: "final-1", html: "<button>One</button>", start: firstStart, end: firstStart + marker.length },
        { id: "final-2", html: "<button>Two</button>", start: secondStart, end: secondStart + marker.length },
      ],
    },
  });
  expect(parts.filter((part) => part.type === "visualization")).toHaveLength(2);
  expect(parts.map((part) => part.type)).toEqual([
    "text",
    "visualization",
    "visualization",
  ]);
});
