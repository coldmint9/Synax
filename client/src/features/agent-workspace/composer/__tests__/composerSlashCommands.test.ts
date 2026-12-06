import { describe, expect, it } from "vitest";
import { QUICK_ACTIONS } from "../../../quick-actions/quickActions";
import {
  SLASH_COMMANDS,
  searchSlashCommands,
  slashCommandsFor,
} from "../composerSlashCommands";

describe("slash command catalog", () => {
  it("keeps the fixed commands flat, compact first", () => {
    expect(SLASH_COMMANDS.map((command) => command.token)).toEqual([
      "/compact",
      "/file",
      "/skill",
      "/mcp",
      "/subagent",
      "/goal",
      "/attach",
      "/side",
    ]);
  });

  it("inserts only the procedures that have a slash mapping", () => {
    const commands = slashCommandsFor(QUICK_ACTIONS);
    expect(commands).toHaveLength(13);
    expect(commands.map((command) => command.token)).toEqual([
      "/compact",
      "/file",
      "/skill",
      "/mcp",
      "/subagent",
      "/goal",
      "/review",
      "/diagnose",
      "/plan",
      "/release",
      "/handoff",
      "/attach",
      "/side",
    ]);
    expect(commands.some((command) => command.quickActionId === "onboarding")).toBe(
      false,
    );
  });

  it("matches Chinese names, aliases and command names", () => {
    expect(searchSlashCommands(SLASH_COMMANDS, "压缩")).toHaveLength(1);
    expect(searchSlashCommands(SLASH_COMMANDS, "压缩")[0].token).toBe("/compact");
    expect(searchSlashCommands(SLASH_COMMANDS, "com")[0].token).toBe("/compact");
    const all = slashCommandsFor(QUICK_ACTIONS);
    expect(searchSlashCommands(all, "review")[0].token).toBe("/review");
    expect(searchSlashCommands(all, "评审")[0].token).toBe("/review");
  });

  it("keeps display order when filtering", () => {
    const tokens = searchSlashCommands(
      slashCommandsFor(QUICK_ACTIONS),
      "改",
    ).map((command) => command.token);
    expect(tokens).toEqual(["/review"]);
  });

  it("returns no rows for an unknown term", () => {
    expect(searchSlashCommands(SLASH_COMMANDS, "does-not-exist")).toEqual([]);
  });
});
