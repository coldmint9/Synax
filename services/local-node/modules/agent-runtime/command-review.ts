import path from "node:path";
import {
  assessArgv,
  assessAssignment,
  HARD_RISKS,
  JUDGEABLE_RISKS,
  symlinkOperands,
  type CommandRisk,
} from "./command-risk-policy.js";
import {
  DYNAMIC,
  globPrefix,
  parseShell,
  type ParsedShell,
  type ShellCommand,
  type ShellSyntaxFeature,
} from "./tools/shell-syntax.js";
















export type PathCheck =
  | { kind: "ok" }
  | { kind: "external"; resolved: string }
  | { kind: "sensitive"; resolved: string }
  | { kind: "invalid"; reason: string };

export interface CommandReviewContext {
  
  cwd: string;
  home?: string;
  
  checkPath(absolute: string, write: boolean): PathCheck;
  
  shadowedExecutable(program: string, cwd: string): string | null;
}

export type FindingKind = CommandRisk | "external" | "background" | "shadowed" | "invalid";

export interface CommandFinding {
  
  subject: string;
  kind: FindingKind;
  reason: string;
}

export interface CommandReview {
  outcome: "allow" | "judge" | "ask" | "deny";
  reason: string;
  
  decisive?: CommandFinding;
  findings: CommandFinding[];
  
  externalPaths: string[];
}

const HARD_KINDS: ReadonlySet<FindingKind> = new Set<FindingKind>([
  ...HARD_RISKS, "external", "background", "shadowed",
]);
const JUDGE_FEATURES: Partial<Record<ShellSyntaxFeature, string>> = {
  control_flow: "uses shell control flow (if/for/while/case)",
  process_substitution: "uses process substitution",
  dynamic_heredoc: "runs command substitutions inside a here-document",
  too_deep: "nests command substitutions too deeply to review",
};
const HARMLESS_DEVICES = /^\/dev\/(?:null|stdin|stdout|stderr|tty|fd\/\d+)$/;
const MAX_NESTING = 4;

export function reviewShellText(command: string, context: CommandReviewContext): CommandReview {
  return new Reviewer(context).shell(parseShell(command, context.home)).finish();
}

export function reviewArgv(argv: readonly string[], context: CommandReviewContext): CommandReview {
  const reviewer = new Reviewer(context);
  reviewer.argv([...argv], 0);
  return reviewer.finish();
}

class Reviewer {
  private readonly findings: CommandFinding[] = [];
  private readonly externalPaths = new Set<string>();
  
  private cwd: string | null;

  constructor(private readonly context: CommandReviewContext) {
    this.cwd = context.cwd;
  }

  shell(parsed: ParsedShell, depth = 0): this {
    if (parsed.features.has("unterminated"))
      this.add("shell syntax", "invalid", "the command has an unterminated quote, substitution or redirection");
    if (parsed.features.has("background"))
      this.add("&", "background", "starts a background process that outlives the review");
    for (const [feature, reason] of Object.entries(JUDGE_FEATURES))
      if (parsed.features.has(feature as ShellSyntaxFeature)) this.add("shell syntax", "unknown", reason!);
    for (const command of parsed.commands) this.command(command, depth);
    return this;
  }

  private command(command: ShellCommand, depth: number): void {
    const words = command.words.map((word) => word.text);
    
    let start = 0;
    while (start < words.length - 1 && /^[A-Za-z_]\w*=/.test(words[start])) {
      const finding = assessAssignment(words[start]);
      if (finding) this.add(words[start].split("=")[0] + "=…", finding.risk, finding.reason);
      start++;
    }
    const globbed = new Set(command.words.filter((word) => word.glob).map((word) => word.text));
    const quoted = new Set(command.words.filter((word) => word.quoted).map((word) => word.text));
    if (start < words.length) this.argv(words.slice(start), depth, globbed, quoted);
    for (const redirect of command.redirects) {
      const target = redirect.target?.text;
      if (target === undefined || redirect.operator === "<<<") continue;
      if ((redirect.operator === ">&" || redirect.operator === "<&") && /^(?:\d+|-)$/.test(target)) continue;
      if (HARMLESS_DEVICES.test(target)) continue;
      const write = redirect.operator !== "<";
      const subject = `${redirect.fd ?? ""}${redirect.operator} ${target}`;
      if (this.operand(target, write, subject, redirect.target!.glob) && write)
        this.add(subject, "write", "redirects output into a workspace file");
    }
  }

  argv(
    argv: string[],
    depth: number,
    globbed: ReadonlySet<string> = new Set(),
    quoted: ReadonlySet<string> = new Set(),
  ): void {
    const subject = argv.slice(0, 2).join(" ").replaceAll(DYNAMIC, "$…");
    if (depth > MAX_NESTING) {
      this.add(subject, "unknown", "nests commands too deeply to review");
      return;
    }
    const assessment = assessArgv(argv);
    this.add(subject, assessment.risk, assessment.reason);
    if ((assessment.risk === "read" || assessment.risk === "write") && !argv[0].includes("/")) {
      const shadow = this.context.shadowedExecutable(argv[0], this.cwd ?? this.context.cwd);
      if (shadow) this.add(subject, "shadowed", `${argv[0]} resolves to workspace executable ${shadow}`);
    }
    const write = assessment.risk === "write" || assessment.risk === "destructive";
    
    
    const symlink = write ? symlinkOperands(argv) : null;
    const linkBase = symlink && this.cwd !== null &&
        !path.isAbsolute(symlink.link) && !symlink.link.includes(DYNAMIC)
      ? path.dirname(path.resolve(this.cwd, symlink.link))
      : null;
    assessment.paths.forEach((operand, index) => {
      const base = index === 0 && symlink?.target === operand && linkBase !== null
        ? linkBase
        : undefined;
      this.operand(operand, write, subject, globbed.has(operand), base);
    });
    
    
    
    
    const covered = new Set(assessment.paths);
    for (const token of argv.slice(1)) {
      if (!token || token.includes(DYNAMIC) || covered.has(token)) continue;
      if (assessment.script !== undefined && token === assessment.script) continue;
      const value = token.startsWith("-") && token.includes("=")
        ? token.slice(token.indexOf("=") + 1)
        : token;
      if ((value.startsWith("-") && !quoted.has(token)) || !/[\/.~*]/.test(value) || value === "-") continue;
      this.operand(value, write, subject, /[*?[{]/.test(value));
    }
    if (assessment.chdir !== undefined) {
      const target = assessment.chdir;
      this.cwd = target === null || target.includes(DYNAMIC)
        ? null
        : path.isAbsolute(target) ? path.resolve(target)
        : this.cwd === null ? null : path.resolve(this.cwd, target);
    }
    for (const nested of assessment.nested ?? []) if (nested.length) this.argv(nested, depth + 1);
    if (assessment.script !== undefined) this.shell(parseShell(assessment.script, this.context.home), depth + 1);
  }

  
  private operand(
    operand: string,
    write: boolean,
    subject: string,
    glob = false,
    baseDir?: string,
  ): boolean {
    if (!operand || operand === "-") return true;
    if (operand.includes(DYNAMIC)) {
      this.add(subject, "unknown", `operand ${operand.replaceAll(DYNAMIC, "$…")} is computed at runtime`);
      return false;
    }
    const literal = glob ? globPrefix(operand) : operand;
    if (HARMLESS_DEVICES.test(literal)) return true;
    if (!path.isAbsolute(literal) && this.cwd === null && baseDir === undefined) {
      this.add(subject, "unknown", `${operand} is relative to a directory that cannot be known`);
      return false;
    }
    const absolute = path.resolve(baseDir ?? this.cwd ?? this.context.cwd, literal);
    const check = this.context.checkPath(absolute, write);
    if (check.kind === "ok") return true;
    if (check.kind === "invalid") this.add(subject, "invalid", check.reason);
    else if (check.kind === "external") {
      this.externalPaths.add(check.resolved);
      this.add(subject, "external", `${write ? "writes" : "reads"} ${check.resolved} outside the workspace`);
    } else this.add(subject, "sensitive", `${write ? "writes" : "reads"} credentials or repository control files (${check.resolved})`);
    return false;
  }

  private add(subject: string, kind: FindingKind, reason: string): void {
    this.findings.push({ subject, kind, reason });
  }

  finish(): CommandReview {
    const findings = this.findings;
    const externalPaths = [...this.externalPaths];
    const invalid = findings.find((finding) => finding.kind === "invalid");
    if (invalid) return { outcome: "ask", reason: invalid.reason, decisive: invalid, findings, externalPaths };
    const hard = findings.find((finding) => HARD_KINDS.has(finding.kind));
    if (hard) return { outcome: "ask", reason: `${hard.subject}: ${hard.reason}`, decisive: hard, findings, externalPaths };
    const judged = findings.filter((finding) => JUDGEABLE_RISKS.has(finding.kind as CommandRisk));
    if (judged.length)
      return {
        outcome: "judge",
        reason: judged.slice(0, 3).map((finding) => `${finding.subject}: ${finding.reason}`).join("; "),
        findings,
        externalPaths,
      };
    const writes = findings.some((finding) => finding.kind === "write");
    return {
      outcome: "allow",
      reason: writes
        ? "Automatic review: known commands whose edits all stay inside the workspace."
        : "Automatic review: read-only inspection inside the workspace.",
      findings,
      externalPaths,
    };
  }
}
