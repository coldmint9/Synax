import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runShellCommand, withCommandSignal } from "../tools/exec-async.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    fs.rmSync(dir, { recursive: true, force: true });
});
function workspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "synax-cancel-"));
  dirs.push(dir);
  return dir;
}
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(process.platform === "win32")(
  "owned command cancellation",
  () => {
    it("kills the command group on abort without cancelling another command", async () => {
      const dir = workspace(),
        controller = new AbortController();
      const stopped = withCommandSignal(controller.signal, () =>
        runShellCommand(
          "trap '' TERM; echo ready > ready; sleep 0.3; echo escaped > escaped",
          { cwd: dir },
        ),
      );
      const independent = runShellCommand("sleep 0.1; echo kept", { cwd: dir });
      await vi.waitFor(() =>
        expect(fs.existsSync(path.join(dir, "ready"))).toBe(true),
      );
      controller.abort();
      expect((await stopped).error?.code).toBe("ABORT_ERR");
      expect((await independent).stdout.trim()).toBe("kept");
      await delay(350);
      expect(fs.existsSync(path.join(dir, "escaped"))).toBe(false);
      const alreadyAborted = await withCommandSignal(controller.signal, () =>
        runShellCommand("echo escaped > escaped", { cwd: dir }),
      );
      expect(alreadyAborted.error?.code).toBe("ABORT_ERR");
      expect(fs.existsSync(path.join(dir, "escaped"))).toBe(false);
    });
  },
);
