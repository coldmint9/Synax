import { describe, expect, it } from "vitest";
import {
  applyWorkbenchView,
  isFlowWorkbenchPath,
  isSessionsWorkbenchPath,
  isWorkbenchWorkPath,
  preserveWorkbenchView,
  readWorkbenchMainView,
  resolveWorkbenchNavPanel,
  workbenchViewSearch,
} from "../workbenchMainView";

describe("workbenchMainView", () => {
  it("ignores ?view=board and always reads the workbench as chat", () => {
    expect(readWorkbenchMainView("")).toBe("chat");
    expect(readWorkbenchMainView("?session=s1")).toBe("chat");
    expect(readWorkbenchMainView("?view=board")).toBe("chat");
    expect(readWorkbenchMainView("?session=s1&view=board")).toBe("chat");
    expect(readWorkbenchMainView("?view=chat")).toBe("chat");
  });

  it("preserves the selection when toggling the view query parameter", () => {
    expect(workbenchViewSearch("?session=s1", "board")).toBe(
      "?session=s1&view=board",
    );
    expect(workbenchViewSearch("?session=s1&view=board", "chat")).toBe(
      "?session=s1",
    );
    expect(workbenchViewSearch("?channel=g1", "board")).toBe(
      "?channel=g1&view=board",
    );
    expect(
      applyWorkbenchView("/projects/p/sessions?session=s1", "board"),
    ).toBe("/projects/p/sessions?session=s1&view=board");
    expect(applyWorkbenchView("/flow?channel=g1&view=board", "chat")).toBe(
      "/flow?channel=g1",
    );
    expect(preserveWorkbenchView("/flow?channel=g1", "?session=s1&view=board")).toBe(
      "/flow?channel=g1",
    );
    expect(applyWorkbenchView("/projects/p/sessions?session=s1", "board")).not.toContain(
      "/kanban",
    );
  });

  it("identifies Work, Flow and session paths", () => {
    expect(isWorkbenchWorkPath("/kanban")).toBe(false);
    expect(isWorkbenchWorkPath("/kanban?view=board")).toBe(false);
    expect(isWorkbenchWorkPath("/projects/p/sessions")).toBe(true);
    expect(isWorkbenchWorkPath("/flow")).toBe(true);
    expect(isFlowWorkbenchPath("/flow")).toBe(true);
    expect(isSessionsWorkbenchPath("/projects/p/sessions")).toBe(true);
    expect(isSessionsWorkbenchPath("/flow")).toBe(false);
  });

  it("selects Work for Flow and conversations, and Git for the Git workbench", () => {
    expect(resolveWorkbenchNavPanel("/flow")).toBe("sessions");
    expect(resolveWorkbenchNavPanel("/flow/")).toBe("sessions");
    expect(resolveWorkbenchNavPanel("/projects/p/sessions")).toBe("sessions");
    expect(resolveWorkbenchNavPanel("/projects/p/git")).toBe("git");
  });
});
