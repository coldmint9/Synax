import { describe, expect, it, vi } from "vitest";

const { launch } = vi.hoisted(() => ({ launch: vi.fn(async () => ({ tag: "browser" })) }));

vi.mock("playwright-core", () => ({ chromium: { launch } }));

const { launchChromium } = await import("./chromium-launch.js");

describe("launchChromium", () => {
  it("always launches with the keychain-free flags, keeping caller args", async () => {
    await launchChromium({ executablePath: "/bin/chrome", args: ["--custom"] });
    const options = launch.mock.calls[0]![0] as {
      args: string[];
      env: NodeJS.ProcessEnv;
    };
    expect(options.args).toEqual([
      "--use-mock-keychain",
      "--password-store=basic",
      "--custom",
    ]);
  });

  it("hands the browser an environment that can resolve a keychain", async () => {
    await launchChromium({ headless: true });
    const options = launch.mock.calls[1]![0] as { env: NodeJS.ProcessEnv };
    expect(options.env.PATH).toBe(process.env.PATH);
    if (process.platform === "darwin") {
      expect(options.env.CFFIXED_USER_HOME ?? options.env.HOME).toBeTruthy();
    }
  });

  it("keeps caller-supplied options intact", async () => {
    await launchChromium({ headless: false, ignoreDefaultArgs: ["--foo"] });
    const options = launch.mock.calls[2]![0] as Record<string, unknown>;
    expect(options.headless).toBe(false);
    expect(options.ignoreDefaultArgs).toEqual(["--foo"]);
  });
});
