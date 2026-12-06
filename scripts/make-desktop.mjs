











import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";


export const makeDesktopScripts = {
  darwin: "make:desktop:mac",
  win32: "make:desktop:win",
  linux: "make:desktop:linux",
};

export function resolveMakeDesktopScript(platform) {
  const script = makeDesktopScripts[platform];
  if (script) return script;
  throw new Error(
    `make:desktop 不支持当前平台 ${platform}：桌面产物必须在目标系统上打包。` +
      `可用平台：${Object.keys(makeDesktopScripts).join("、")}。`,
  );
}









export function npmInvocation(script, options = {}) {
  const platform = options.platform ?? process.platform;
  const npmCli = ("npmExecPath" in options ? options.npmExecPath : process.env.npm_execpath)?.trim();
  if (npmCli) {
    return { command: process.execPath, args: [npmCli, "run", script], shell: false };
  }
  return platform === "win32"
    ? { command: "npm.cmd", args: ["run", script], shell: true }
    : { command: "npm", args: ["run", script], shell: false };
}




export function runMakeDesktop(options = {}) {
  const platform = options.platform ?? process.platform;
  const argv = options.argv ?? process.argv.slice(2);
  const spawn = options.spawn ?? spawnSync;
  const log = options.log ?? console.log;
  const env = options.env ?? process.env;
  if (argv.length) {
    throw new Error("用法：npm run make:desktop（无需参数）；按平台直接运行 npm run make:desktop:mac|win|linux。");
  }
  const script = resolveMakeDesktopScript(platform);
  const { command, args, shell } = npmInvocation(script, {
    platform,
    npmExecPath: options.npmExecPath ?? env.npm_execpath,
  });
  log(`[make:desktop] ${platform} → npm run ${script}`);
  const result = spawn(command, args, { stdio: "inherit", env, shell });
  if (result?.error) throw result.error;
  if (result?.signal) return 1;
  return result?.status ?? 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = runMakeDesktop();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
