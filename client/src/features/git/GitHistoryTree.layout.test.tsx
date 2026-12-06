













import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { GitBranch } from "lucide-react";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, LaunchOptions, Page } from "playwright-core";
import type { GitWorkspaceSummary } from "../../adapters/transport/project";
import GitHistoryTree from "./GitHistoryTree";
import { ContextMenuProvider } from "../../shared/ui/context-menu/ContextMenuProvider";

const SOURCE_DIR = path.resolve(import.meta.dirname, "../..");
const GIT_DIR = path.resolve(import.meta.dirname);
const WORKSPACE_ROOT = path.resolve(SOURCE_DIR, "../..");
const CAPTURE_DIR = path.join(WORKSPACE_ROOT, ".synax/verify");


const PAGE_STYLESHEETS = ["gitWorkbench.css", "gitHistory.css"] as const;

const DESKTOP_WIDTHS = [1440, 1280, 1024] as const;
const MOBILE_WIDTHS = [900, 640, 375, 320] as const;
const DESKTOP_HEIGHT = 900;
const MOBILE_HEIGHT = 800;

const PIXEL = 1;
const TEST_TIMEOUT = 60_000;
const SETUP_TIMEOUT = 120_000;
const CAPTURE = process.env.GIT_LAYOUT_CAPTURE === "1";

const SYSTEM_CHROME_PATHS = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
];


const FIXTURE_PROJECTS = [
  {
    name: "example-service",
    path: "/fixture/example-service",
    role: "primary",
  },
  {
    name: "synax-harness-desktop-runtime-and-packages",
    path: "/fixture/synax-harness-desktop-runtime-and-packages",
    role: "reference",
  },
] as const;

const fixtureWorkspace: GitWorkspaceSummary = {
  repositoryRoot: "/fixture/synax-harness",
  defaultPath: "/fixture/synax-harness",
  branches: [],
  worktrees: [
    {
      path: "/fixture/synax-harness",
      head: "9e1c0f7a2b3c4d5e",
      branch: "main",
      detached: false,
      primary: true,
      locked: false,
      prunable: false,
      managed: false,
      dirty: false,
      sessionCount: 0,
    },
  ],
  commits: [
    {
      id: "9e1c0f7a2b3c4d5e",
      parents: ["4b7d2a1c9e8f", "c3f5a8b2d1e9"],
      subject: "Merge branch 'feature/git-history-layout' into main",
      author: "Alex Chen",
      authoredAt: "2026-09-26T09:12:00Z",
      refs: ["main"],
      rebase: false,
    },
    {
      id: "4b7d2a1c9e8f",
      parents: ["7d2e9f4b8a6c"],
      subject: "Align history rail with row rhythm",
      author: "Alex Chen",
      authoredAt: "2026-09-25T17:40:00Z",
      refs: ["feature/git-history-layout"],
      rebase: false,
    },
    {
      id: "c3f5a8b2d1e9",
      parents: ["af6b0d3c7e5a"],
      subject: "Narrow the inspector rail on laptops",
      author: "Casey Wu",
      authoredAt: "2026-09-25T14:05:00Z",
      refs: ["refs/remotes/origin/feat-narrow"],
      rebase: false,
    },
    {
      id: "7d2e9f4b8a6c",
      parents: ["af6b0d3c7e5a"],
      subject: "Keep long project names on one line",
      author: "Rin Ito",
      authoredAt: "2026-09-24T11:22:00Z",
      refs: [],
      rebase: false,
    },
    {
      id: "af6b0d3c7e5a",
      parents: ["2c8d5e0f1a4b"],
      subject: "Replace the history table wrapper",
      author: "Rin Ito",
      authoredAt: "2026-09-23T08:15:00Z",
      refs: [],
      rebase: false,
    },
    {
      id: "2c8d5e0f1a4b",
      parents: ["e0b9c47d6253"],
      subject: "Compact the history toolbar",
      author: "Casey Wu",
      authoredAt: "2026-09-22T19:02:00Z",
      refs: [],
      rebase: false,
    },
    {
      id: "e0b9c47d6253",
      parents: [],
      subject: "Initial history tree",
      author: "Alex Chen",
      authoredAt: "2026-09-21T10:00:00Z",
      refs: [],
      rebase: false,
    },
  ],
};

const SELECTED_SUBJECT = fixtureWorkspace.commits![0].subject;


function GitWorkbenchFixture() {
  return (
    <main className="git-workbench git-workbench-modern git-history-page">
      <div className="git-workbench-shell">
        <section className="git-workbench-main">
          <div className="git-project-switcher-wrap">
            <button
              type="button"
              className="git-project-switcher git-control"
              aria-haspopup="dialog"
              aria-expanded="true"
              aria-label="切换项目"
            >
              <span className="git-project-switcher__kicker">项目</span>
              <span className="git-project-switcher__name" title={FIXTURE_PROJECTS[0].path}>
                {FIXTURE_PROJECTS[0].name}
              </span>
            </button>
            <div className="git-project-popover" role="dialog" aria-label="切换项目" data-slot="popover">
              <div className="git-project-popover__head">项目</div>
              {FIXTURE_PROJECTS.map((project, index) => (
                <button
                  key={project.name}
                  type="button"
                  className="git-project git-control"
                  data-active={index === 0}
                  title={project.path}
                >
                  <span className="git-project__name">{project.name}</span>
                  {project.role === "reference" && <span className="git-project__tag">只读</span>}
                  <span className="git-project__path">{project.path}</span>
                  {index === 0 && (
                    <span className="git-project__branch">
                      <GitBranch size={11} aria-hidden="true" />
                      <span className="git-project__branch-name">feature/git-history-layout</span>
                    </span>
                  )}
                </button>
              ))}
            </div>
          </div>
          <h1 className="sr-only">历史</h1>
          <section className="mr-history-card flex min-h-0 flex-1 flex-col">
            <GitHistoryTree workspace={fixtureWorkspace} />
          </section>
        </section>
      </div>
    </main>
  );
}

let browser: Browser;
let layoutCss = "";
let fixtureHtml = "";


async function compileProductionCss() {
  const indexPath = path.join(SOURCE_DIR, "index.css");
  const [{ default: postcss }, { default: tailwind }] = await Promise.all([
    import("postcss"),
    import("@tailwindcss/postcss"),
  ]);
  const global = await postcss([tailwind({})]).process(readFileSync(indexPath, "utf8"), {
    from: indexPath,
  });
  const pageCss = PAGE_STYLESHEETS.map((name) =>
    readFileSync(path.join(GIT_DIR, name), "utf8"),
  ).join("\n");
  return `${global.css}\n${pageCss}`;
}


function renderFixtureHtml() {
  window.localStorage?.removeItem("git-history-pane-width");
  const { container, unmount } = render(
    <MemoryRouter>
      <ContextMenuProvider>
        <GitWorkbenchFixture />
      </ContextMenuProvider>
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole("button", { name: SELECTED_SUBJECT }));
  const inspector = container.querySelector(".git-commit-inspector");
  const html = container.innerHTML;
  unmount();
  if (!inspector) {
    throw new Error(
      "fixture expected the desktop inspector to open after selecting a commit; the drawer path means happy-dom viewport is below 1024px",
    );
  }
  return html;
}

async function launchLayoutBrowser() {
  const { chromium } = await import("playwright-core");
  const systemChrome = SYSTEM_CHROME_PATHS.find((candidate) => existsSync(candidate));
  const options: LaunchOptions = systemChrome ? { channel: "chrome" } : {};
  try {
    return await chromium.launch({
      headless: true,
      args: ["--force-device-scale-factor=1"],
      ...options,
    });
  } catch (error) {
    throw new Error(
      [
        systemChrome
          ? `Could not launch the system Chrome at ${systemChrome}.`
          : "No system Chrome was found and Playwright has no downloadable Chromium in this checkout.",
        "Install Google Chrome, or run `npx playwright install chromium` once, then rerun this layout test.",
        `Original error: ${error instanceof Error ? error.message : String(error)}`,
      ].join("\n"),
    );
  }
}

function layoutDocument(dark: boolean) {
  
  return [
    `<!doctype html><html lang="zh-CN"${dark ? ' class="dark"' : ""}>`,
    '<head><meta charset="utf-8">',
    `<style>${layoutCss.replace(/<\/style/gi, "<\\/style")}</style>`,
    "<style>html,body{height:100%;margin:0}#git-layout-frame{height:100vh}</style>",
    "</head><body>",
    `<div id="git-layout-frame">${fixtureHtml}</div>`,
    "</body></html>",
  ].join("");
}

async function withLayoutPage(
  width: number,
  height: number,
  run: (page: Page) => Promise<void>,
  dark = false,
) {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
    offline: true,
    colorScheme: dark ? "dark" : "light",
  });
  const page = await context.newPage();
  try {
    await page.setContent(layoutDocument(dark), { waitUntil: "load" });
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await run(page);
  } finally {
    await context.close();
  }
}

function readTableGeometry() {
  const wrap = document.querySelector<HTMLElement>(".history-tree-table-wrap");
  const rail = document.querySelector<SVGSVGElement>(".history-tree-rail");
  const head = document.querySelector<HTMLTableSectionElement>(".history-tree-content thead");
  const rows = Array.from(
    document.querySelectorAll<HTMLTableRowElement>(".history-tree-content tbody tr"),
  );
  const circles = Array.from(rail?.querySelectorAll<SVGCircleElement>("circle") ?? []);
  if (!wrap || !rail || !head || rows.length === 0 || circles.length === 0) {
    throw new Error("history table geometry is missing");
  }
  const wrapTop = wrap.getBoundingClientRect().top;
  const railBox = rail.getBoundingClientRect();
  const viewBox = rail.viewBox.baseVal;
  const scaleY = viewBox.height > 0 ? railBox.height / viewBox.height : 1;
  const subjectCenter = (index: number) => {
    const subject =
      rows[index].querySelector<HTMLElement>(".history-row-subject, strong");
    const box = (subject ?? rows[index]).getBoundingClientRect();
    return box.top + box.height / 2;
  };
  return {
    rowCount: rows.length,
    circleCount: circles.length,
    rowHeightToken: Number.parseFloat(
      getComputedStyle(wrap).getPropertyValue("--history-row-height"),
    ),
    rowHeights: rows.map((row) => row.getBoundingClientRect().height),
    firstRowCenter: subjectCenter(0),
    lastRowCenter: subjectCenter(rows.length - 1),
    firstNodeCenter:
      railBox.top + Number(circles[0].getAttribute("cy")) * scaleY,
    lastNodeCenter:
      railBox.top + Number(circles[circles.length - 1].getAttribute("cy")) * scaleY,
    headerHeight: head.getBoundingClientRect().height,
    railTopOffset: railBox.top - wrapTop,
    titleColumnWidth: rows[0].cells[0].getBoundingClientRect().width,
  };
}

function readProjectNav() {
  const nav = document.querySelector<HTMLElement>(".git-project-popover");
  const names = Array.from(document.querySelectorAll<HTMLElement>(".git-project__name"));
  if (!nav || names.length === 0) throw new Error("project popover is missing");
  const navBox = nav.getBoundingClientRect();
  const navStyles = getComputedStyle(nav);
  const contentRight =
    navBox.right -
    Number.parseFloat(navStyles.borderRightWidth || "0") -
    Number.parseFloat(navStyles.paddingRight || "0");
  return {
    navClientWidth: nav.clientWidth,
    navScrollWidth: nav.scrollWidth,
    contentRight,
    names: names.map((name) => {
      const box = name.getBoundingClientRect();
      const styles = getComputedStyle(name);
      
      const lineHeight =
        styles.lineHeight === "normal"
          ? Number.parseFloat(styles.fontSize) * 1.3
          : Number.parseFloat(styles.lineHeight);
      const lineCount = Math.max(1, Math.round(box.height / lineHeight));
      return {
        text: name.textContent ?? "",
        whiteSpace: styles.whiteSpace,
        textAlign: styles.textAlign,
        right: box.right,
        width: box.width,
        lineCount,
      };
    }),
  };
}


function portalMobileInspector() {
  const layout = document.querySelector<HTMLElement>(".git-history-layout");
  const inspector = layout?.querySelector(".git-commit-inspector");
  if (!layout || !inspector) {
    throw new Error("fixture must contain the desktop inspector before simulating the drawer");
  }
  inspector.remove();
  layout.classList.add("has-inspector");
}

function readMobileLayout() {
  const layout = document.querySelector<HTMLElement>(".git-history-layout");
  const island = layout?.querySelector<HTMLElement>(".git-history-island") ?? null;
  const toolbar = document.querySelector<HTMLElement>(".history-tree-toolbar");
  const search = document.querySelector<HTMLElement>(".history-tree-search");
  if (!layout || !island || !toolbar || !search) {
    throw new Error("mobile layout nodes are missing");
  }
  const layoutBox = layout.getBoundingClientRect();
  const islandBox = island.getBoundingClientRect();
  const toolbarBox = toolbar.getBoundingClientRect();
  const searchBox = search.getBoundingClientRect();
  const columns = getComputedStyle(layout).gridTemplateColumns;
  return {
    hasInspectorClass: layout.classList.contains("has-inspector"),
    islandCount: layout.querySelectorAll(":scope > .git-history-island").length,
    gridTemplateColumns: columns,
    
    phantomTracks: columns
      .split(/\s+/)
      .filter(Boolean)
      .slice(1)
      .map((token) => Number.parseFloat(token))
      .filter((size) => !Number.isFinite(size) || size > 1),
    layoutWidth: layoutBox.width,
    layoutRight: layoutBox.right,
    islandWidth: islandBox.width,
    islandRight: islandBox.right,
    documentScrollWidth: document.documentElement.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
    innerWidth: window.innerWidth,
    toolbarScrollWidth: toolbar.scrollWidth,
    toolbarClientWidth: toolbar.clientWidth,
    toolbarLeft: toolbarBox.left,
    toolbarRight: toolbarBox.right,
    search: {
      left: searchBox.left,
      right: searchBox.right,
      top: searchBox.top,
      bottom: searchBox.bottom,
    },
  };
}

function readThemeSurfaces() {
  const workbench = document.querySelector<HTMLElement>(".git-workbench-modern");
  const island = document.querySelector<HTMLElement>(".git-history-island");
  const title = document.querySelector<HTMLElement>(".history-table-title-button strong");
  const toolbar = document.querySelector<HTMLElement>(".history-tree-toolbar");
  if (!workbench || !island || !title || !toolbar) {
    throw new Error("theme surface nodes are missing");
  }
  return {
    darkClass: document.documentElement.classList.contains("dark"),
    workbenchBackground: getComputedStyle(workbench).backgroundColor,
    islandBackground: getComputedStyle(island).backgroundColor,
    islandColor: getComputedStyle(island).color,
    titleColor: getComputedStyle(title).color,
    toolbarColor: getComputedStyle(toolbar).color,
  };
}

function readIslandWidth() {
  const island = document.querySelector<HTMLElement>(".git-history-island");
  if (!island) throw new Error("history island is missing");
  return island.getBoundingClientRect().width;
}


function closeInspectorInDom() {
  const layout = document.querySelector<HTMLElement>(".git-history-layout");
  if (!layout) throw new Error("history layout is missing");
  layout.querySelector(".git-commit-inspector")?.remove();
  layout.classList.remove("has-inspector");
}

function replaceHistoryWithWorktrees(rowCount: number) {
  const card = document.querySelector<HTMLElement>(".mr-history-card");
  if (!card?.parentElement) throw new Error("history card is missing");
  const rows = Array.from(
    { length: rowCount },
    (_, index) =>
      `<tr><td><div class="worktree-branch"><strong>worktree-${index}</strong></div>` +
      `<code class="worktree-path">/fixture/worktrees/wt-${index}</code></td>` +
      `<td><span class="worktree-badge">无未提交修改</span></td>` +
      `<td><span class="worktree-session-count">—</span></td><td></td></tr>`,
  ).join("");
  
  const holder = document.createElement("div");
  holder.innerHTML =
    '<section class="git-worktree-island"><div class="worktree-table-scroll">' +
    '<table aria-label="Git 工作树列表"><thead><tr><th>分支 / 工作目录</th><th>目录状态</th>' +
    `<th>关联会话</th><th>操作</th></tr></thead><tbody>${rows}</tbody></table></div>` +
    `<footer class="worktree-footer">${rowCount} 个工作树</footer></section>`;
  const island = holder.firstElementChild;
  if (!island) throw new Error("worktree stand-in was not created");
  card.replaceWith(island);
}

function scrollToLastWorktree() {
  const island = document.querySelector<HTMLElement>(".git-worktree-island");
  if (!island) throw new Error("worktree stand-in is missing");
  const rows = Array.from(island.querySelectorAll<HTMLTableRowElement>("tbody tr"));
  const last = rows[rows.length - 1];
  if (!last) throw new Error("worktree stand-in has no rows");
  const scrolled: { className: string; scrollTop: number }[] = [];
  for (let node = last.parentElement; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (
      /(auto|scroll|overlay)/.test(style.overflowY) &&
      node.scrollHeight > node.clientHeight + 1
    ) {
      node.scrollTop = node.scrollHeight;
      scrolled.push({
        className: String(node.className),
        scrollTop: node.scrollTop,
      });
    }
  }
  window.scrollTo(0, document.documentElement.scrollHeight);
  const box = last.getBoundingClientRect();
  return {
    rowCount: rows.length,
    scrolled,
    windowScrolled: window.scrollY > 0,
    lastTop: box.top,
    lastBottom: box.bottom,
    viewportHeight: window.innerHeight,
  };
}

describe("Git history layout in Chromium", () => {
  beforeAll(async () => {
    layoutCss = await compileProductionCss();
    fixtureHtml = renderFixtureHtml();
    browser = await launchLayoutBrowser();
  }, SETUP_TIMEOUT);

  afterAll(async () => {
    await browser?.close();
  });

  for (const width of DESKTOP_WIDTHS) {
    it(
      `keeps ${width}px rows, rail and header on one grid`,
      async () => {
        await withLayoutPage(width, DESKTOP_HEIGHT, async (page) => {
          const table = await page.evaluate(readTableGeometry);

          expect(table.circleCount).toBe(table.rowCount);
          const graph = await page.evaluate(() => {
            const rail = document.querySelector<SVGSVGElement>(".history-tree-rail");
            const paths = Array.from(rail?.querySelectorAll("path") ?? []);
            return {
              width: Number(rail?.getAttribute("width") ?? 0),
              pathCount: paths.length,
              strokes: paths.map((path) => getComputedStyle(path).stroke),
            };
          });
          expect(graph.width, `${width}px rail width`).toBeGreaterThan(12);
          expect(graph.pathCount, `${width}px graph paths`).toBeGreaterThan(1);
          expect(new Set(graph.strokes).size, `${width}px lane colors`).toBeGreaterThan(1);
          expect(table.rowHeightToken).toBe(45);
          for (const height of table.rowHeights) {
            expect(
              Math.abs(height - table.rowHeightToken),
              `${width}px row height ${height} vs ${table.rowHeightToken}px token`,
            ).toBeLessThan(PIXEL);
          }
          expect(
            Math.abs(table.firstRowCenter - table.firstNodeCenter),
            `${width}px first row center vs first SVG node`,
          ).toBeLessThan(PIXEL);
          expect(
            Math.abs(table.lastRowCenter - table.lastNodeCenter),
            `${width}px last row center vs last SVG node`,
          ).toBeLessThan(PIXEL);
          expect(
            Math.abs(table.headerHeight - table.railTopOffset),
            `${width}px header ${table.headerHeight}px vs rail top ${table.railTopOffset}px`,
          ).toBeLessThan(PIXEL);
          expect(
            table.titleColumnWidth,
            `${width}px title column`,
          ).toBeGreaterThanOrEqual(80);

          const nav = await page.evaluate(readProjectNav);
          expect(nav.names).toHaveLength(FIXTURE_PROJECTS.length);
          expect(nav.navScrollWidth).toBeLessThanOrEqual(nav.navClientWidth + 1);
          for (const name of nav.names) {
            expect(name.whiteSpace, `${width}px ${name.text} wrapping`).toBe("nowrap");
            expect(
              ["left", "start"],
              `${width}px ${name.text} alignment`,
            ).toContain(name.textAlign);
            expect(
              name.right,
              `${width}px ${name.text} right edge vs nav content edge`,
            ).toBeLessThanOrEqual(nav.contentRight + 0.5);
            expect(
              name.lineCount,
              `${width}px ${name.text} rendered on ${name.lineCount} lines`,
            ).toBe(1);
            expect(name.width, `${width}px ${name.text} width`).toBeGreaterThan(0);
          }
        });
      },
      TEST_TIMEOUT,
    );
  }

  for (const width of MOBILE_WIDTHS) {
    it(
      `drops the phantom inspector column at ${width}px`,
      async () => {
        await withLayoutPage(width, MOBILE_HEIGHT, async (page) => {
          await page.evaluate(portalMobileInspector);
          const mobile = await page.evaluate(readMobileLayout);

          expect(mobile.hasInspectorClass).toBe(true);
          expect(mobile.islandCount).toBe(1);
          expect(
            mobile.phantomTracks,
            `${width}px grid-template-columns: ${mobile.gridTemplateColumns}`,
          ).toEqual([]);
          expect(
            Math.abs(mobile.islandWidth - mobile.layoutWidth),
            `${width}px island ${mobile.islandWidth}px vs layout ${mobile.layoutWidth}px`,
          ).toBeLessThan(PIXEL);
          expect(mobile.islandRight).toBeLessThanOrEqual(mobile.layoutRight + 0.5);
          expect(
            mobile.documentScrollWidth,
            `${width}px document width`,
          ).toBeLessThanOrEqual(mobile.innerWidth + 1);
          expect(mobile.bodyScrollWidth).toBeLessThanOrEqual(mobile.innerWidth + 1);

          expect(mobile.toolbarScrollWidth).toBeLessThanOrEqual(
            mobile.toolbarClientWidth + 1,
          );
          expect(mobile.search.left).toBeGreaterThanOrEqual(mobile.toolbarLeft - 0.5);
          expect(mobile.search.right).toBeLessThanOrEqual(mobile.toolbarRight + 0.5);
        });
      },
      TEST_TIMEOUT,
    );
  }

  it(
    "keeps history as a narrow rail beside the patch stage",
    async () => {
      await withLayoutPage(1280, DESKTOP_HEIGHT, async (page) => {
        const withStage = await page.evaluate(() => {
          const island = document.querySelector<HTMLElement>(".git-history-island");
          const stage = document.querySelector<HTMLElement>(".git-commit-inspector, .git-commit-stage");
          const shell = document.querySelector<HTMLElement>(".git-project-nav");
          if (!island || !stage) throw new Error("rail or stage is missing");
          return {
            islandWidth: island.getBoundingClientRect().width,
            stageWidth: stage.getBoundingClientRect().width,
            hasProjectColumn: Boolean(shell),
          };
        });
        expect(withStage.hasProjectColumn).toBe(false);
        expect(withStage.islandWidth).toBeGreaterThanOrEqual(260);
        expect(withStage.islandWidth).toBeLessThanOrEqual(320);
        expect(withStage.stageWidth).toBeGreaterThan(withStage.islandWidth);
        await page.evaluate(closeInspectorInDom);
        const afterClose = await page.evaluate(readIslandWidth);
        expect(afterClose).toBeGreaterThanOrEqual(260);
        expect(afterClose).toBeLessThanOrEqual(320);
      });
    },
    TEST_TIMEOUT,
  );

  it(
    "repaints surfaces and text between light and dark",
    async () => {
      await withLayoutPage(1440, DESKTOP_HEIGHT, async (page) => {
        const light = await page.evaluate(readThemeSurfaces);
        await page.evaluate(() => {
          document.documentElement.classList.add("dark");
        });
        const dark = await page.evaluate(readThemeSurfaces);

        expect(light.darkClass).toBe(false);
        expect(dark.darkClass).toBe(true);
        expect(light.islandBackground).not.toBe("rgba(0, 0, 0, 0)");
        expect(dark.islandBackground).not.toBe(light.islandBackground);
        expect(dark.workbenchBackground).not.toBe(light.workbenchBackground);
        expect(dark.titleColor).not.toBe(light.titleColor);
        expect(dark.toolbarColor).not.toBe(light.toolbarColor);
        expect(dark.islandColor).not.toBe(light.islandColor);
      });
    },
    TEST_TIMEOUT,
  );

  it(
    "keeps a tall worktree list reachable by scrolling",
    async () => {
      await withLayoutPage(1440, DESKTOP_HEIGHT, async (page) => {
        await page.evaluate(replaceHistoryWithWorktrees, 40);
        const scrolled = await page.evaluate(scrollToLastWorktree);

        expect(scrolled.rowCount).toBe(40);
        expect(
          scrolled.scrolled.length > 0 || scrolled.windowScrolled,
          "no scrollable container kept the tall list reachable",
        ).toBe(true);
        for (const container of scrolled.scrolled) {
          expect(container.scrollTop, `${container.className} did not scroll`).toBeGreaterThan(0);
        }
        expect(scrolled.lastTop).toBeGreaterThanOrEqual(-0.5);
        expect(
          scrolled.lastBottom,
          `last row bottom ${scrolled.lastBottom}px vs viewport ${scrolled.viewportHeight}px`,
        ).toBeLessThanOrEqual(scrolled.viewportHeight + 1);
      });
    },
    TEST_TIMEOUT,
  );

  it(
    "lets titles hug the graph without overlapping merge curves",
    async () => {
      await withLayoutPage(1280, DESKTOP_HEIGHT, async (page) => {
        const geometry = await page.evaluate(() => {
          const wrap = document.querySelector<HTMLElement>(".history-tree-table-wrap");
          const rail = document.querySelector<SVGSVGElement>(".history-tree-rail");
          const subject = document.querySelector<HTMLElement>(".history-row-subject");
          const chip = document.querySelector<HTMLElement>(".history-row-ref, .git-head-label");
          if (!wrap || !rail || !subject) throw new Error("graph or subject is missing");
          const ink = [
            ...Array.from(rail.querySelectorAll("path")),
            ...Array.from(rail.querySelectorAll("circle")),
          ];
          const inkRight = Math.max(
            ...ink.map((node) => node.getBoundingClientRect().right),
          );
          const subjectBox = subject.getBoundingClientRect();
          const chipStyle = chip ? getComputedStyle(chip) : null;
          return {
            inkRight,
            subjectLeft: subjectBox.left,
            gap: subjectBox.left - inkRight,
            chipBackground: chipStyle?.backgroundColor ?? "",
            chipColor: chipStyle?.color ?? "",
            resizerDisplay: getComputedStyle(
              document.querySelector(".git-history-resizer")!,
            ).display,
            islandWidth: document
              .querySelector(".git-history-island")!
              .getBoundingClientRect().width,
          };
        });
        expect(geometry.gap, "title overlapped the graph").toBeGreaterThanOrEqual(5);
        expect(geometry.gap, "unused gap between graph and title").toBeLessThanOrEqual(12);
        expect(geometry.chipBackground).not.toBe("rgba(0, 0, 0, 0)");
        expect(geometry.chipColor).not.toBe("rgba(0, 0, 0, 0)");
        expect(geometry.resizerDisplay).not.toBe("none");
        await page.evaluate(() => {
          document
            .querySelector<HTMLElement>(".git-history-layout")!
            .style.setProperty("--git-history-pane", "480px");
        });
        const widened = await page.evaluate(
          () =>
            document
              .querySelector(".git-history-island")!
              .getBoundingClientRect().width,
        );
        expect(widened).toBeGreaterThan(geometry.islandWidth + 80);
        expect(widened).toBeGreaterThanOrEqual(470);
        expect(widened).toBeLessThanOrEqual(490);
      });
    },
    TEST_TIMEOUT,
  );

  it(
    "hides the history pane resizer when the stage stacks",
    async () => {
      await withLayoutPage(900, MOBILE_HEIGHT, async (page) => {
        const display = await page.evaluate(
          () =>
            getComputedStyle(document.querySelector(".git-history-resizer")!)
              .display,
        );
        expect(display).toBe("none");
      });
    },
    TEST_TIMEOUT,
  );

  it.runIf(CAPTURE)(
    "writes the 1440px dark page for review",
    async () => {
      await withLayoutPage(
        1440,
        DESKTOP_HEIGHT,
        async (page) => {
          await mkdir(CAPTURE_DIR, { recursive: true });
          await page.screenshot({
            path: path.join(CAPTURE_DIR, "git-workbench-layout.png"),
            fullPage: false,
          });
          await writeFile(
            path.join(CAPTURE_DIR, "git-workbench-layout.html"),
            await page.content(),
            "utf8",
          );
        },
        true,
      );
    },
    TEST_TIMEOUT,
  );
});
