














import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BrowserServer, LaunchOptions, Page } from "playwright-core";
import type { SuperGraph, SuperNode } from "../../../../../packages/contracts/super-coding";
import type { SessionBackgroundProcess } from "../../../adapters/transport/agentRuntime";
import { agentRuntimeApi } from "../../../adapters/transport/agentRuntime";
import { superCodingApi } from "../../../adapters/transport/super-coding";
import { SuperWorkflowBoard } from "./SuperWorkflowBoard";

vi.mock("../../../adapters/transport/super-coding", () => ({
  superCodingApi: { getGraph: vi.fn(), sendCommand: vi.fn() },
}));

vi.mock("../../../adapters/transport/agentRuntime", () => ({
  agentRuntimeApi: {
    listSessionProcesses: vi.fn(),
    stopSessionProcess: vi.fn(),
    deleteSessionProcess: vi.fn(),
    getSessionEnvironmentSubagents: async (sessionId: string) => ({
      sessionId,
      subagents: [],
      refreshedAt: "",
    }),
  },
}));

vi.mock("../../../adapters/transport/runtimeEventBus", () => ({
  subscribe: () => () => {},
}));



vi.mock("../../../shared/hooks/useLocale", () => ({
  useLocale: () => ({ locale: "en", t: (key: string) => key }),
}));

const SOURCE_DIR = path.resolve(import.meta.dirname, "../../..");
const WORKSPACE_ROOT = path.resolve(SOURCE_DIR, "../..");
const CAPTURE_DIR = path.join(WORKSPACE_ROOT, ".synax/verify");
const BOARD_CSS = path.join(import.meta.dirname, "superWorkflowBoard.css");


const PANEL_WIDTHS = [340, 300, 240] as const;

const TITLE_MIN_WIDTH = 56;
const PANEL_HEIGHT = 620;

const PIXEL = 1;
const TEST_TIMEOUT = 60_000;
const SETUP_TIMEOUT = 120_000;
const CAPTURE = process.env.SUPER_FLOW_LAYOUT_CAPTURE === "1";

const COMMAND =
  'i=0; while [ $i -lt 60 ]; do i=$((i+1)); echo "heartbeat $i $(date +%H:%M:%S)"; sleep 5; done';

const getGraph = vi.mocked(superCodingApi.getGraph);
const listProcesses = vi.mocked(agentRuntimeApi.listSessionProcesses);

type CardState = "running" | "confirming";

let browserServer: BrowserServer | undefined;
let layoutPage: Page;
let layoutCss = "";
let fixtures: Record<CardState, string>;
let expandedHtml = "";

function processItem(): SessionBackgroundProcess {
  return {
    id: "cmd_f43f0c82",
    command: COMMAND,
    pid: 79056,
    state: "active",
    exitCode: null,
    startedAt: "2026-11-19T00:00:00.000Z",
    endedAt: null,
    terminalId: "term_bg",
    projectId: "p1",
    kind: "service",
    ports: [],
    cwd: "/Users/developer/workspace/synax-harness",
  };
}

function runNode(id: string, overrides: Partial<SuperNode> = {}): SuperNode {
  return {
    id,
    title: `Task ${id}`,
    taskType: "implement",
    objective: `Objective ${id}`,
    deliverable: `Deliverable ${id}`,
    acceptance: [],
    scope: [],
    status: "running",
    depth: 0,
    model: "",
    effort: "high",
    childSessionId: `child-${id}`,
    messages: 0,
    summary: "A summary long enough to wrap inside the detail copy.",
    error: null,
    createdAt: "2026-11-19T00:00:00.000Z",
    updatedAt: "2026-11-19T00:08:00.000Z",
    ...overrides,
  };
}

function liveRun(): SuperGraph {
  return {
    id: "super:s1:2",
    sessionId: "s1",
    title: "gateway-session-tail",
    rev: 2,
    phase: "running",
    maxNodes: 8,
    maxConcurrent: 5,
    nodes: [
      runNode("impl"),
      runNode("map", { status: "running" }),
      runNode("verify", { status: "queued", childSessionId: null }),
    ],
    edges: [],
    stages: [
      { id: "build", title: "Build", nodeIds: ["impl"], status: "running" },
      { id: "verify", title: "Verify", nodeIds: ["map", "verify"], status: "pending" },
    ],
    verifyNodeId: null,
    createdAt: "2026-11-19T00:00:00.000Z",
    updatedAt: "2026-11-19T00:16:00.000Z",
  };
}


async function compileProductionCss() {
  const indexPath = path.join(SOURCE_DIR, "index.css");
  const [{ default: postcss }, { default: tailwind }] = await Promise.all([
    import("postcss"),
    import("@tailwindcss/postcss"),
  ]);
  const global = await postcss([tailwind({})]).process(
    readFileSync(indexPath, "utf8"),
    { from: indexPath },
  );
  return `${global.css}\n${readFileSync(BOARD_CSS, "utf8")}`;
}






async function cardHtml(confirming: boolean) {
  const { container, unmount } = render(<SuperWorkflowBoard sessionId="s1" />);
  await waitFor(() =>
    expect(container.querySelector(".super-flow-run")).toBeTruthy(),
  );
  if (confirming) {
    fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
    await screen.findByRole("button", { name: "Confirm stop" });
  }
  const html = container.querySelector(".super-flow")?.outerHTML ?? "";
  unmount();
  if (!html.includes("super-flow-run")) {
    throw new Error("fixture expected a background process card");
  }
  return html;
}

async function launchLayoutBrowserServer() {
  const { chromium } = await import("playwright-core");
  
  
  const attempts: LaunchOptions[] = [{ channel: "chrome" }, {}];
  let last: unknown;
  for (const options of attempts) {
    try {
      return await chromium.launchServer({
        host: "127.0.0.1",
        headless: true,
        args: ["--force-device-scale-factor=1"],
        ...options,
      });
    } catch (error) {
      last = error;
    }
  }
  throw new Error(
    [
      "No headless Chromium was available for the background-task card layout test.",
      "Install Google Chrome, or run `npx playwright install chromium` once, then rerun.",
      `Original error: ${last instanceof Error ? last.message : String(last)}`,
    ].join("\n"),
  );
}

function layoutDocument(html: string) {
  return [
    '<!doctype html><html lang="en" class="dark">',
    '<head><meta charset="utf-8">',
    `<style>${layoutCss.replace(/<\/style/gi, "<\\/style")}</style>`,
    "<style>html,body{height:100%;margin:0;background:var(--background, #0b0b0c)}#super-flow-frame{height:100vh;width:100%}</style>",
    "</head><body>",
    `<div id="super-flow-frame">${html}</div>`,
    "</body></html>",
  ].join("");
}

async function withLayoutPage(
  width: number,
  html: string,
  run: (page: Page) => Promise<void>,
) {
  await layoutPage.setViewportSize({ width, height: PANEL_HEIGHT });
  await layoutPage.setContent(layoutDocument(html), { waitUntil: "load" });
  await layoutPage.evaluate(() => document.fonts.ready.then(() => true));
  await run(layoutPage);
}


function readCardGeometry() {
  const card = document.querySelector<HTMLElement>(".super-flow-run");
  const hit = card?.querySelector<HTMLElement>(".super-flow-run-hit") ?? null;
  const title = card?.querySelector<HTMLElement>(".super-flow-run-title") ?? null;
  const actions = card?.querySelector<HTMLElement>(".super-flow-actions") ?? null;
  if (!card || !hit || !title || !actions) {
    throw new Error("background task card geometry is missing");
  }
  const cardBox = card.getBoundingClientRect();
  const hitBox = hit.getBoundingClientRect();
  const titleBox = title.getBoundingClientRect();
  const actionsBox = actions.getBoundingClientRect();
  return {
    card: {
      right: cardBox.right,
      clientWidth: card.clientWidth,
      scrollWidth: card.scrollWidth,
      paddingRight: Number.parseFloat(getComputedStyle(card).paddingRight),
    },
    hit: {
      right: hitBox.right,
      bottom: hitBox.bottom,
      width: hitBox.width,
    },
    title: {
      right: titleBox.right,
      width: titleBox.width,
      truncated: title.scrollWidth > title.clientWidth + 1,
    },
    actions: {
      left: actionsBox.left,
      right: actionsBox.right,
      top: actionsBox.top,
      width: actionsBox.width,
      labels: Array.from(actions.querySelectorAll("button")).map(
        (button) => button.textContent,
      ),
    },
  };
}








async function expandedCardHtml() {
  const run = liveRun();
  getGraph.mockResolvedValue({ graph: run, runs: [run] });
  listProcesses.mockResolvedValue({ items: [] });
  const { container, unmount } = render(<SuperWorkflowBoard sessionId="s1" />);
  fireEvent.click(
    await screen.findByRole("button", { name: /gateway-session-tail/ }),
  );
  
  
  await waitFor(() =>
    expect(container.querySelectorAll(".super-flow-group")).toHaveLength(2),
  );
  const html = container.querySelector(".super-flow")?.outerHTML ?? "";
  unmount();
  if (!html.includes("super-flow-run-body")) {
    throw new Error("fixture expected the expanded workflow card");
  }
  return html;
}


function readExpandedGeometry() {
  const flow = document.querySelector<HTMLElement>(".super-flow");
  const viewport = document.querySelector<HTMLElement>(".super-flow-viewport");
  const card = document.querySelector<HTMLElement>(
    '.super-flow-run[data-expanded="true"]',
  );
  const hit = card?.querySelector<HTMLElement>(".super-flow-run-hit") ?? null;
  const body = card?.querySelector<HTMLElement>(".super-flow-run-body") ?? null;
  const group = body?.querySelector<HTMLElement>(".super-flow-group") ?? null;
  const node = body?.querySelector<HTMLElement>(".super-flow-node") ?? null;
  if (!flow || !viewport || !card || !hit || !body || !group || !node) {
    throw new Error("expanded workflow card geometry is missing");
  }
  const cardBox = card.getBoundingClientRect();
  const bodyBox = body.getBoundingClientRect();
  const nodeBox = node.getBoundingClientRect();
  const groupBox = group.getBoundingClientRect();
  return {
    flow: {
      left: cardBox.left,
      scrollWidth: flow.scrollWidth,
      clientWidth: flow.clientWidth,
    },
    viewport: {
      scrollWidth: viewport.scrollWidth,
      clientWidth: viewport.clientWidth,
    },
    card: {
      left: cardBox.left,
      right: cardBox.right,
      scrollWidth: card.scrollWidth,
      clientWidth: card.clientWidth,
    },
    hit: { bottom: hit.getBoundingClientRect().bottom },
    body: {
      left: bodyBox.left,
      right: bodyBox.right,
      top: bodyBox.top,
      width: bodyBox.width,
    },
    group: { left: groupBox.left, right: groupBox.right },
    node: {
      left: nodeBox.left,
      right: nodeBox.right,
      width: nodeBox.width,
    },
  };
}

beforeAll(async () => {
  getGraph.mockResolvedValue({ graph: null, runs: [] });
  listProcesses.mockResolvedValue({ items: [processItem()] });
  fixtures = {
    running: await cardHtml(false),
    confirming: await cardHtml(true),
  };
  expandedHtml = await expandedCardHtml();
  layoutCss = await compileProductionCss();
  browserServer = await launchLayoutBrowserServer();
  const { chromium } = await import("playwright-core");
  const browser = await chromium.connect(browserServer.wsEndpoint());
  layoutPage = await browser.newPage({
    deviceScaleFactor: 1,
    offline: true,
    colorScheme: "dark",
  });
}, SETUP_TIMEOUT);

afterAll(async () => {
  await browserServer?.kill();
});

describe("background task card", () => {
  it("never paints the action cluster over the command title", async () => {
    for (const state of Object.keys(fixtures) as CardState[]) {
      for (const width of PANEL_WIDTHS) {
        await withLayoutPage(width, fixtures[state], async (page) => {
          const geometry = await page.evaluate(readCardGeometry);
          const where = `${state} card in a ${width}px panel`;

          expect(geometry.actions.width, where).toBeGreaterThan(0);
          
          const separated =
            geometry.hit.right <= geometry.actions.left + PIXEL ||
            geometry.hit.bottom <= geometry.actions.top + PIXEL;
          expect(separated, where).toBe(true);
          expect(geometry.actions.right, where).toBeLessThanOrEqual(
            geometry.card.right - geometry.card.paddingRight + PIXEL,
          );
          expect(geometry.title.right, where).toBeLessThanOrEqual(
            geometry.hit.right + PIXEL,
          );
          expect(geometry.card.scrollWidth, where).toBeLessThanOrEqual(
            geometry.card.clientWidth + PIXEL,
          );
          if (width >= 300) {
            expect(geometry.title.width, where).toBeGreaterThan(
              TITLE_MIN_WIDTH,
            );
          }

          if (CAPTURE && (width === 340 || width === 300)) {
            await mkdir(CAPTURE_DIR, { recursive: true });
            await page.screenshot({
              path: path.join(
                CAPTURE_DIR,
                `super-flow-card-${width}-${state}.png`,
              ),
            });
          }
        });
      }
    }
  }, TEST_TIMEOUT);

  it("opens the run's tasks inside the card without widening the panel", async () => {
    for (const width of PANEL_WIDTHS) {
      await withLayoutPage(width, expandedHtml, async (page) => {
        const geometry = await page.evaluate(readExpandedGeometry);
        const where = `expanded card in a ${width}px panel`;

        
        expect(geometry.body.top, where).toBeGreaterThanOrEqual(
          geometry.hit.bottom - PIXEL,
        );
        
        expect(geometry.flow.scrollWidth, where).toBeLessThanOrEqual(
          geometry.flow.clientWidth + PIXEL,
        );
        expect(geometry.viewport.scrollWidth, where).toBeLessThanOrEqual(
          geometry.viewport.clientWidth + PIXEL,
        );
        expect(geometry.card.scrollWidth, where).toBeLessThanOrEqual(
          geometry.card.clientWidth + PIXEL,
        );
        
        expect(geometry.body.left, where).toBeGreaterThanOrEqual(
          geometry.card.left - PIXEL,
        );
        expect(geometry.body.right, where).toBeLessThanOrEqual(
          geometry.card.right + PIXEL,
        );
        expect(geometry.body.width, where).toBeGreaterThan(120);
        
        expect(geometry.group.left, where).toBeGreaterThanOrEqual(
          geometry.body.left - PIXEL,
        );
        expect(geometry.group.right, where).toBeLessThanOrEqual(
          geometry.body.right + PIXEL,
        );
        expect(geometry.node.left, where).toBeGreaterThanOrEqual(
          geometry.body.left - PIXEL,
        );
        expect(geometry.node.right, where).toBeLessThanOrEqual(
          geometry.body.right + PIXEL,
        );
        expect(geometry.node.width, where).toBeGreaterThan(100);

        if (CAPTURE) {
          await mkdir(CAPTURE_DIR, { recursive: true });
          await page.screenshot({
            path: path.join(CAPTURE_DIR, `super-flow-expanded-${width}.png`),
          });
        }
      });
    }
  }, TEST_TIMEOUT);
});
