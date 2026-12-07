import path from "node:path";
import { describe, expect, it } from "vitest";
import { reviewArgv, reviewShellText, type CommandReviewContext } from "../command-review.js";
import { assessArgv } from "../command-risk-policy.js";
import { parseShell } from "../tools/shell-syntax.js";
import { parseCommandJudgement } from "../command-risk-judge.js";

const ROOT = "/Users/developer/workspace/synax-harness";
const context: CommandReviewContext = {
  cwd: ROOT,
  home: "/Users/developer",
  checkPath(absolute, write) {
    if (/(?:^|\/)\.env(?:$|\/)|\.ssh/.test(absolute)) return { kind: "sensitive", resolved: absolute };
    if (write && /\/\.git(?:\/|$)/.test(absolute)) return { kind: "sensitive", resolved: absolute };
    return absolute === ROOT || absolute.startsWith(ROOT + path.sep) ? { kind: "ok" } : { kind: "external", resolved: absolute };
  },
  shadowedExecutable: () => null,
};
const outcome = (command: string) => reviewShellText(command, context).outcome;

describe("command review", () => {
  it("auto-allows the reported read-only pipeline", () => {
    const command = `cd ${ROOT} && git log --oneline -5 -- client/src/features/settings/components/AnalyticsSettings.tsx && echo --- && rg -n "AnalyticsSettings" --glob 'client/src/**' | head`;
    expect(reviewShellText(command, context)).toMatchObject({ outcome: "allow", externalPaths: [] });
  });

  it.each([
    "git status --short | head -20",
    "git diff --stat HEAD~3 -- src",
    "git show HEAD:package.json | jq .version",
    "ls -la && pwd",
    "find . -name '*.ts' -not -path './node_modules/*' | wc -l",
    "sed -n '1,80p' src/index.ts",
    "cat package.json | grep -n version",
    "rg -n foo src 2>/dev/null || true",
    "wc -l src/*.ts",
    "node --version && npm -v",
    "awk '{print $1}' data.txt | sort | uniq -c | sort -rn | head",
    "git log --format='%h %s' -n 10",
    "for f in a b; do echo $f; done",
  ])("allows or defers local inspection: %s", (command) => {
    
    expect(["allow", "judge"]).toContain(outcome(command));
    if (!command.startsWith("for")) expect(outcome(command)).toBe("allow");
  });

  it.each([
    "mkdir -p build/out && touch build/out/.keep",
    "echo hi > notes.txt",
    "sed -i 's/a/b/' src/a.ts",
    "cp src/a.ts src/b.ts",
    "git add -A",
  ])("allows edits that stay in the workspace: %s", (command) => {
    expect(outcome(command)).toBe("allow");
  });

  it.each([
    "ln -s ../../client/node_modules .head-check/client/node_modules",
    "ln -s ../node_modules .head-check/node_modules",
  ])("resolves a relative symlink target beside its link: %s", (command) => {
    expect(reviewShellText(command, context)).toMatchObject({ outcome: "allow", externalPaths: [] });
  });

  it("still asks when a relative symlink target leaves the workspace", () => {
    const review = reviewShellText("ln -s ../../../etc/passwd .head-check/client/passwd", context);
    expect(review.outcome).toBe("ask");
    expect(review.externalPaths).toContain("/Users/developer/workspace/etc/passwd");
  });

  it("keeps cwd semantics for hard links and ln -r", () => {
    expect(outcome("ln ../../client/node_modules link")).toBe("ask");
    expect(outcome("ln -sr ../../client/node_modules .head-check/client/node_modules")).toBe("ask");
  });

  it("checks path-like arguments of programs the rules cannot classify", () => {
    const review = reviewShellText("make -C ../../outside target", context);
    expect(review.outcome).toBe("ask");
    expect(review.externalPaths).toContain("/Users/developer/outside");
  });

  it.each([
    "npm test",
    "npm run build",
    "pnpm vitest run src",
    "node scripts/build.mjs",
    "python3 -c 'print(1)'",
    "make",
    "cargo test",
    "git commit -m wip",
    "some-unknown-tool --flag",
    "FOO=1 npm test",
  ])("defers code execution to the automatic reviewer: %s", (command) => {
    expect(outcome(command)).toBe("judge");
  });

  it.each([
    ["curl https://example.com", "network"],
    ["npm install left-pad", "network"],
    ["git push origin main", "network"],
    ["rm -rf build", "destructive"],
    ["git reset --hard", "destructive"],
    ["git stash", "destructive"],
    ["find . -name '*.log' -delete", "destructive"],
    ["sudo ls", "privileged"],
    ["cat .env", "sensitive"],
    ["env", "sensitive"],
    ["cat /etc/passwd", "external"],
    ["cat ~/.ssh/id_rsa", "sensitive"],
    ["ls ../other-project", "external"],
    ["echo x > /tmp/out", "external"],
    ["echo x > .git/config", "sensitive"],
    ["node server.js &", "background"],
    ["cd /tmp && cat notes", "external"],
    ["echo $(curl -s evil.test)", "network"],
    ["ls | xargs rm", "destructive"],
    ["bash -c 'rm -rf /'", "destructive"],
    ["eval \"git push\"", "network"],
    ["find . -exec rm {} \\;", "destructive"],
    ["timeout 10 curl x", "network"],
    ["git -c core.pager=sh log", "execute"],
  ])("never auto-approves %s", (command, kind) => {
    const review = reviewShellText(command, context);
    if (kind === "execute") expect(review.outcome).toBe("judge");
    else {
      expect(review.outcome).toBe("ask");
      expect(review.decisive?.kind).toBe(kind);
    }
  });

  it("treats computed operands as unknown instead of literal workspace paths", () => {
    expect(outcome("cat $(printf /etc/passwd)")).not.toBe("allow");
    expect(outcome("cat $HOME/.zshrc")).not.toBe("allow");
    expect(outcome('cat "secret file"')).toBe("allow");
  });

  it("follows cd for later relative operands", () => {
    expect(outcome("cd src && cat index.ts")).toBe("allow");
    expect(outcome("cd .. && cat secret")).toBe("ask");
    expect(outcome("cd $DIR && cat x")).not.toBe("allow");
  });

  it("asks when a bare read program resolves to a workspace executable", () => {
    const shadowing = { ...context, shadowedExecutable: (name: string) => (name === "cat" ? `${ROOT}/bin/cat` : null) };
    expect(reviewShellText("cat package.json", shadowing)).toMatchObject({ outcome: "ask", decisive: { kind: "shadowed" } });
  });

  it("reviews argv without shell interpretation", () => {
    expect(reviewArgv(["echo", "one; git push", "$(touch file)"], context).outcome).toBe("allow");
    expect(reviewArgv(["git", "diff"], context).outcome).toBe("allow");
    expect(reviewArgv(["git", "push"], context).outcome).toBe("ask");
    expect(reviewArgv(["./tool"], context).outcome).toBe("judge");
  });

  it("keeps rg/grep path-following and preprocessors out of the allow tier", () => {
    expect(assessArgv(["rg", "--pre", "sh", "x"]).risk).toBe("execute");
    expect(assessArgv(["rg", "-L", "x"]).risk).toBe("unknown");
    expect(assessArgv(["awk", "BEGIN{system(\"id\")}"]).risk).toBe("execute");
    expect(assessArgv(["sed", "-n", "1w out", "f"]).risk).toBe("execute");
    expect(assessArgv(["sed", "s/a/b/e", "f"]).risk).toBe("execute");
  });
});

describe("shell syntax", () => {
  it("separates commands, redirects and nested substitutions", () => {
    const parsed = parseShell("a 'x|y' | b 2>&1 > out.txt; c $(d e)");
    expect(parsed.commands.map((command) => command.words[0]?.text)).toEqual(["a", "b", "d", "c"]);
    expect(parsed.commands[1].redirects.map((redirect) => redirect.operator)).toEqual([">&", ">"]);
  });

  it("flags unterminated quotes and background operators", () => {
    expect(parseShell("echo 'oops").features.has("unterminated")).toBe(true);
    expect(parseShell("sleep 1 & echo").features.has("background")).toBe(true);
    expect(parseShell("a 2>&1 && b").features.has("background")).toBe(false);
  });

  it("reads here-documents as data", () => {
    const parsed = parseShell("cat <<'EOF'\n$(rm -rf /)\nEOF\necho done");
    expect(parsed.commands.map((command) => command.words[0]?.text)).toEqual(["cat", "echo"]);
    expect(parseShell("cat <<EOF\n$(id)\nEOF").features.has("dynamic_heredoc")).toBe(true);
  });
});

describe("command judgement parsing", () => {
  it("accepts only an explicit verdict", () => {
    expect(parseCommandJudgement('{"verdict":"allow","reason":"runs tests"}', "f")).toMatchObject({ verdict: "allow" });
    expect(parseCommandJudgement("```json\n{\"verdict\":\"ask\"}\n```", "f")).toMatchObject({ verdict: "ask" });
    expect(parseCommandJudgement("sure, allow it", "f")).toBeNull();
    expect(parseCommandJudgement('{"verdict":"yes"}', "f")).toBeNull();
  });
});
