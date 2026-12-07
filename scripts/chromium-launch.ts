import { chromium, type Browser, type LaunchOptions } from "playwright-core";
import { chromiumProcessEnvironment } from "../services/mcp/browser/browser-process-env.js";
import { KEYCHAIN_FREE_ARGS } from "../services/mcp/browser/browser-launch.js";










export function launchChromium(options: LaunchOptions = {}): Promise<Browser> {
  return chromium.launch({
    ...options,
    args: [...KEYCHAIN_FREE_ARGS, ...(options.args ?? [])],
    env: chromiumProcessEnvironment(options.env),
  });
}
