import fs from "node:fs";
import path from "node:path";
import { runtimeAsset } from "../../../infrastructure/runtime/runtime-paths.js";
import {
  SYNAX_DIR,
  SYNAX_RULES_DIR,
  PROJECT_RULE_FILES,
  type LoadedInstructions,
} from "./synax-context-types.js";
import { countTokens } from "../context-tokenizer.js";

export function loadBuiltinAgentRules(): string {
  const file = runtimeAsset(import.meta.url, "builtin/AGENTS.md", "instructions/AGENTS.md");
  return fs.readFileSync(file, "utf8").trim();
}

export function resolveInstructionWorkDir(startDir: string): string | null {
  return (
    instructionDirectories(startDir).reverse().find(instructionFileExists) ??
    null
  );
}


function instructionDirectories(startDir: string): string[] {
  const cwd = fs.realpathSync(startDir);
  const directories: string[] = [];
  for (let current = cwd; ; current = path.dirname(current)) {
    directories.push(current);
    if (fs.existsSync(path.join(current, ".git"))) return directories.reverse();
    if (current === path.dirname(current)) return [cwd];
  }
}

function instructionFileExists(dir: string): boolean {
  for (const name of PROJECT_RULE_FILES) {
    if (fs.existsSync(path.join(dir, name))) return true;
  }
  return false;
}

export function findPrimaryInstructionFile(workDir: string): string | null {
  for (const name of [...PROJECT_RULE_FILES].reverse()) {
    const candidate = path.join(workDir, name);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

export function loadInstructionFile(
  filePath: string,
  workDir: string,
): LoadedInstructions | null {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    return {
      sourceFile: path.basename(filePath),
      workDir,
      body: stripFrontmatter(raw).trim(),
      raw,
    };
  } catch {
    return null;
  }
}

export function loadProjectInstructions(
  workDir: string,
): LoadedInstructions | null {
  const resolved = resolveInstructionWorkDir(workDir) ?? workDir;
  const primary = findPrimaryInstructionFile(resolved);
  if (!primary) return null;
  return loadInstructionFile(primary, resolved);
}

function prepareRuleBody(body: string): string {
  return stripFrontmatter(body).trim();
}



export const PROJECT_RULE_FILE_MAX_CHARS = 8_000;



function truncateRuleFileForPrompt(
  body: string,
  absolutePath: string,
  maxChars: number,
): string {
  if (!Number.isFinite(maxChars) || body.length <= maxChars) return body;
  if (maxChars <= 0) return "";
  const notice = `\n\n[...truncated to the first ${maxChars} of ${body.length} characters. Read the complete rule file with file.read path=${JSON.stringify(absolutePath)}.]`;
  if (maxChars <= notice.length) return body.slice(0, maxChars);
  return body.slice(0, maxChars - notice.length).trimEnd() + notice;
}




export function loadProjectRulesSection(
  workDir: string,
  options: { maxChars?: number; maxCharsPerFile?: number } = {},
): string | null {
  const {
    maxChars = Number.POSITIVE_INFINITY,
    maxCharsPerFile = PROJECT_RULE_FILE_MAX_CHARS,
  } = options;
  let directories: string[];
  try {
    directories = instructionDirectories(workDir);
  } catch (error) {
    return truncateForPrompt(
      `[Project rules unavailable: ${(error as NodeJS.ErrnoException).code ?? "read error"}]`,
      maxChars,
    );
  }
  const root = directories[0];
  const parts: Array<{ heading: string; body: string }> = [];
  const files = [...PROJECT_RULE_FILES];
  for (const directory of directories) {
    for (const name of files) {
      const filePath = path.join(directory, name);
      const source = path.relative(root, filePath).split(path.sep).join("/");
      let body: string;
      try {
        try {
          fs.lstatSync(filePath);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
          throw error;
        }
        const realPath = fs.realpathSync(filePath);
        const relative = path.relative(root, realPath);
        if (
          relative === ".." ||
          relative.startsWith(`..${path.sep}`) ||
          path.isAbsolute(relative)
        ) {
          body = "[Rule unavailable: symlink outside the project rule root.]";
        } else if (!fs.statSync(realPath).isFile()) {
          body = "[Rule unavailable: not a regular file.]";
        } else {
          body = truncateRuleFileForPrompt(
            prepareRuleBody(fs.readFileSync(realPath, "utf8")),
            realPath,
            maxCharsPerFile,
          );
        }
      } catch (error) {
        body = `[Rule unavailable: ${(error as NodeJS.ErrnoException).code ?? "read error"}]`;
      }
      if (body)
        parts.push({
          heading: `### ${JSON.stringify(source).replace(/</g, "\\u003c")}\n\n`,
          body,
        });
    }
  }
  if (parts.length === 0) return null;
  const truncationPolicy = Number.isFinite(maxCharsPerFile)
    ? ` Each rule file is written up to ${maxCharsPerFile} characters; a longer file ends with a truncation notice naming the full path, which you must read before work governed by the omitted rules.`
    : "";
  const precedence = `Project rule order: root to cwd; within each directory CLAUDE.md, then AGENTS.md. Later rules take precedence within user authorization and runtime limits.${truncationPolicy}\n\n`;
  const full =
    precedence + parts.map(({ heading, body }) => heading + body).join("\n\n");
  if (full.length <= maxChars) return full;

  const omitted =
    "[Project rules are incomplete: lower-priority rules omitted or truncated for this preview budget. Read the source files before work governed by omitted rules.]\n\n";
  let remaining = maxChars - precedence.length - omitted.length;
  const kept: string[] = [];
  for (const { heading, body } of parts.toReversed()) {
    const bodyBudget = remaining - heading.length - (kept.length ? 2 : 0);
    if (bodyBudget < PROMPT_TRUNCATION_MARKER.length) break;
    const section = heading + truncateForPrompt(body, bodyBudget);
    kept.unshift(section);
    remaining -= section.length + (kept.length > 1 ? 2 : 0);
  }
  return (precedence + omitted + kept.join("\n\n")).slice(
    0,
    Math.max(0, maxChars),
  );
}

export function loadMergedProjectInstructions(workDir: string): string | null {
  return loadProjectRulesSection(workDir);
}

export function loadScopedRules(
  workDir: string,
  relativePath: string,
): string[] {
  const rulesDir = path.join(workDir, SYNAX_DIR, SYNAX_RULES_DIR);
  if (!fs.existsSync(rulesDir)) return [];

  const normalized = relativePath.replace(/\\/g, "/");
  const matches: string[] = [];

  for (const entry of fs.readdirSync(rulesDir)) {
    if (!entry.endsWith(".md")) continue;
    const filePath = path.join(rulesDir, entry);
    try {
      const raw = fs.readFileSync(filePath, "utf8");
      const globs = parseRuleGlobs(raw);
      if (
        globs.length === 0 ||
        globs.some((glob) => matchGlob(glob, normalized))
      ) {
        const body = stripFrontmatter(raw).trim();
        if (body) matches.push(body);
      }
    } catch {
      continue;
    }
  }

  return matches;
}

function parseRuleGlobs(raw: string): string[] {
  const fm = parseFrontmatter(raw);
  if (!fm) return [];
  const globs: string[] = [];
  const block = fm.match(/globs:\s*\[([^\]]+)\]/);
  if (block) {
    for (const part of block[1].split(",")) {
      const cleaned = part.trim().replace(/^['"]|['"]$/g, "");
      if (cleaned) globs.push(cleaned);
    }
  }
  const lineMatches = fm.matchAll(/-\s*["']([^"']+)["']/g);
  for (const match of lineMatches) {
    if (match[1].includes("**") || match[1].includes("/")) globs.push(match[1]);
  }
  return globs;
}

function matchGlob(glob: string, filePath: string): boolean {
  const pattern = glob
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "§§")
    .replace(/\*/g, "[^/]*")
    .replace(/§§/g, ".*");
  return new RegExp(`^${pattern}$`).test(filePath);
}

export function stripFrontmatter(content: string): string {
  return content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
}

export function parseFrontmatter(content: string): string | null {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  return match?.[1] ?? null;
}

export function hasLockedSection(content: string): boolean {
  return /<!--\s*synax:locked\b/.test(content);
}

const PROMPT_TRUNCATION_MARKER = "\n\n[...truncated for context budget...]";

export function truncateForPrompt(text: string, maxChars = 24_000): string {
  if (text.length <= maxChars) return text;
  if (maxChars < PROMPT_TRUNCATION_MARKER.length)
    return PROMPT_TRUNCATION_MARKER.slice(0, Math.max(0, maxChars));
  return (
    text.slice(0, maxChars - PROMPT_TRUNCATION_MARKER.length) +
    PROMPT_TRUNCATION_MARKER
  );
}



export interface ProjectRuleIndexEntry {
  path: string;
  title: string;
  must: string[];
}

export interface ProjectRuleFile {
  path: string;
  absolutePath: string;
  body: string;
}

const MUST_HEADING = /(强制|高危|must|required|locked)/i;
const MUST_CLAUSE = /【(?:强制|高危)】|[Mm]ust:|<!--\s*synax:locked\b/;

function titleOf(body: string, source: string): string {
  const heading = body.match(/^#+\s+(.+)$/m);
  if (heading?.[1]) return heading[1].replace(/\s+/g, " ").trim();
  return source;
}

function mustPointers(body: string): string[] {
  const pointers: string[] = [];
  const seen = new Set<string>();
  const add = (value: string) => {
    const pointer = value.replace(/\s+/g, " ").trim();
    if (!pointer || seen.has(pointer)) return;
    seen.add(pointer);
    pointers.push(pointer.slice(0, 160));
  };
  for (const match of body.matchAll(/^#+\s+(.+)$/gm)) {
    if (MUST_HEADING.test(match[1])) add(match[1]);
  }
  for (const line of body.split(/\r?\n/)) {
    if (MUST_CLAUSE.test(line)) add(line.replace(/^[-*\s]+/, ""));
  }
  return pointers;
}

function collectProjectRuleFiles(workDir: string): ProjectRuleFile[] {
  let directories: string[];
  try {
    directories = instructionDirectories(workDir);
  } catch {
    return [];
  }
  const root = directories[0];
  const files: ProjectRuleFile[] = [];
  for (const directory of directories) {
    for (const name of PROJECT_RULE_FILES) {
      const filePath = path.join(directory, name);
      try {
        try {
          fs.lstatSync(filePath);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
          throw error;
        }
        const realPath = fs.realpathSync(filePath);
        const relative = path.relative(root, realPath);
        if (
          relative === ".." ||
          relative.startsWith(`..${path.sep}`) ||
          path.isAbsolute(relative)
        ) {
          continue;
        }
        if (!fs.statSync(realPath).isFile()) continue;
        const source = path.relative(root, filePath).split(path.sep).join("/");
        const body = prepareRuleBody(fs.readFileSync(realPath, "utf8"));
        if (body) files.push({ path: source, absolutePath: realPath, body });
      } catch {
        continue;
      }
    }
  }
  return files;
}


export function indexProjectRules(workDir: string): {
  text: string | null;
  entries: ProjectRuleIndexEntry[];
  files: ProjectRuleFile[];
} {
  const files = collectProjectRuleFiles(workDir);
  const entries = files.map((file) => ({
    path: file.path,
    title: titleOf(file.body, file.path),
    must: mustPointers(file.body),
  }));
  if (!entries.length) return { text: null, entries, files };
  const preamble =
    "Project rule index (path, title, must-clause pointers). Later rules take precedence. Load a pointed fragment from the runtime section or read the file before work governed by it; this index is not a head truncation of the file.";
  return {
    text: `${preamble}\n${JSON.stringify(entries)}`,
    entries,
    files,
  };
}

function sectionBody(body: string, pointer: string): string | null {
  const lines = body.split(/\r?\n/);
  const index = lines.findIndex((line) => line.includes(pointer) || line.replace(/^#+\s+/, "").trim() === pointer);
  if (index < 0) return null;
  const start = lines[index].startsWith("#") ? index : Math.max(0, index - 1);
  const heading = /^#+/;
  const depth = (lines[start].match(/^#+/) ?? [""])[0].length;
  const collected: string[] = [lines[start]];
  for (let cursor = start + 1; cursor < lines.length; cursor += 1) {
    const next = lines[cursor].match(/^#+/);
    if (next && (depth === 0 || next[0].length <= depth)) break;
    collected.push(lines[cursor]);
    if (collected.join("\n").length > 4_000) break;
  }
  const text = collected.join("\n").trim();
  return text || null;
}

const RULE_FRAGMENT_TOKEN_BUDGET = 2_000;






export function loadProjectRuleFragments(
  files: readonly ProjectRuleFile[],
  entries: readonly ProjectRuleIndexEntry[],
  options: { prompt?: string; budgetTokens?: number } = {},
): string | null {
  const budget = options.budgetTokens ?? RULE_FRAGMENT_TOKEN_BUDGET;
  const promptTerms = (options.prompt ?? "").toLowerCase();
  const blocks: string[] = [];
  let spent = 0;
  const consider = (heading: string, body: string | null) => {
    if (!body) return;
    const block = `### ${heading}\n\n${body}`;
    const tokens = countTokens(block);
    if (tokens > budget) return;
    if (spent + tokens > budget) return;
    blocks.push(block);
    spent += tokens;
  };
  for (const entry of entries) {
    const file = files.find((item) => item.path === entry.path);
    if (!file) continue;
    for (const pointer of entry.must) {
      consider(`${JSON.stringify(entry.path)} :: ${pointer}`, sectionBody(file.body, pointer));
    }
    if (promptTerms) {
      for (const match of file.body.matchAll(/^#+\s+(.+)$/gm)) {
        const title = match[1].trim();
        if (entry.must.includes(title)) continue;
        if (!title.toLowerCase().split(/\s+/).some((term) => term.length > 2 && promptTerms.includes(term.toLowerCase())))
          continue;
        consider(`${JSON.stringify(entry.path)} :: ${title}`, sectionBody(file.body, title));
      }
    }
  }
  if (!blocks.length) return null;
  return ["## Project rule fragments", "Must-clauses and this-turn matches from the frozen rule index. Read the source file for anything the index points to that is not included here.", ...blocks].join("\n\n");
}
