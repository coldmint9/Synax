import { chromium, type Browser, type LaunchOptions } from "playwright-core";
import { chromiumProcessEnvironment } from "../services/local-node/modules/agent-runtime/tools/browser/browser-process-env.js";
import { KEYCHAIN_FREE_ARGS } from "../services/local-node/modules/agent-runtime/tools/browser/browser-launch.js";










export function launchChromium(options: LaunchOptions = {}): Promise<Browser> {
  return chromium.launch({
    ...options,
    args: [...KEYCHAIN_FREE_ARGS, ...(options.args ?? [])],
    env: chromiumProcessEnvironment(options.env),
  });
}
