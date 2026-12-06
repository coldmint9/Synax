import { execFile } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { ensureNoSpotlightIndex } from "./git-repo-tuning.js";

const execFileAsync = promisify(execFile);


export class GitCloneError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GitCloneError";
  }
}

export interface CloneRepositoryInput {
  repoUrl: string;
  
  destination: string;
  




  hostToken?(host: string): string | undefined;
  timeoutMs?: number;
  signal?: AbortSignal;
  
  run?: typeof execFileAsync;
}

interface ParsedRemote {
  url: string;
  host: string | null;
  https: boolean;
}






export function parseCloneRemote(repoUrl: string): ParsedRemote {
  const url = repoUrl.trim();
  if (!url || url.startsWith("-")) throw new GitCloneError("仓库地址不合法。");
  const scp = /^git@([^:/]+):(.+)$/.exec(url);
  if (scp) return { url, host: scp[1].toLowerCase(), https: false };
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
    let parsed: URL;
    try { parsed = new URL(url); } catch { throw new GitCloneError("仓库地址不合法。"); }
    const protocol = parsed.protocol.toLowerCase();
    if (!["http:", "https:", "ssh:", "git:"].includes(protocol) || !parsed.hostname) {
      throw new GitCloneError("仓库地址不合法。");
    }
    return { url, host: parsed.hostname.toLowerCase(), https: protocol === "http:" || protocol === "https:" };
  }
  throw new GitCloneError("仓库地址不是受支持的 Git 地址。");
}









export function sshCloneUrl(remote: ParsedRemote): string {
  if (!remote.https) return remote.url;
  const parsed = new URL(remote.url);
  const repositoryPath = parsed.pathname.replace(/^\/+/, "");
  if (!parsed.hostname || !repositoryPath) throw new GitCloneError("仓库地址不是受支持的 Git 地址。");
  if (!parsed.port) return `git@${parsed.hostname}:${repositoryPath}`;
  return `ssh://git@${parsed.hostname}:${parsed.port}/${repositoryPath}`;
}


function httpsCloneUrl(remote: ParsedRemote, host: string): string {
  const parsed = new URL(remote.url);
  const repositoryPath = parsed.pathname.replace(/^\/+/, "");
  if (!repositoryPath) throw new GitCloneError("仓库地址不是受支持的 Git 地址。");
  return `https://${parsed.port ? `${host}:${parsed.port}` : host}/${repositoryPath}`;
}

function sshEnvironment(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    
    GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? "ssh -o BatchMode=yes",
  };
}

function httpsEnvironment(host: string, token: string): NodeJS.ProcessEnv {
  const header = Buffer.from(`oauth2:${token}`).toString("base64");
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `http.https://${host}/.extraHeader`,
    GIT_CONFIG_VALUE_0: `Authorization: Basic ${header}`,
  };
}









export async function cloneRepository(input: CloneRepositoryInput): Promise<void> {
  const remote = parseCloneRemote(input.repoUrl);
  const run = input.run ?? execFileAsync;
  const cwd = path.dirname(input.destination);
  await mkdir(cwd, { recursive: true });
  const clone = (repoUrl: string, env: NodeJS.ProcessEnv) => run("git", ["clone", repoUrl, input.destination], {
    env,
    cwd,
    timeout: input.timeoutMs ?? 10 * 60_000,
    maxBuffer: 8 * 1024 * 1024,
    ...(input.signal ? { signal: input.signal } : {}),
  });
  const discard = () => rm(input.destination, { recursive: true, force: true }).catch(() => undefined);

  try {
    await clone(sshCloneUrl(remote), sshEnvironment());
    await ensureNoSpotlightIndex(input.destination);
    return;
  } catch (error) {
    await discard();
    const sshReason = cloneDiagnosis(error, remote.host);
    const token = remote.host ? input.hostToken?.(remote.host) : undefined;
    if (!token || !remote.host) throw new GitCloneError(`${sshReason}。${tokenAdvice(remote.host)}`);
    try {
      await clone(httpsCloneUrl(remote, remote.host), httpsEnvironment(remote.host, token));
      await ensureNoSpotlightIndex(input.destination);
    } catch (retry) {
      await discard();
      throw new GitCloneError(
        `${sshReason}；改用 GitLab 令牌重试仍未通过（${cloneDiagnosis(retry, remote.host)}）。请确认令牌权限或本机 SSH 配置。`,
      );
    }
  }
}


function tokenAdvice(host: string | null): string {
  const target = host ?? "该主机";
  return `请在本机配置 ${target} 的 SSH 密钥（~/.ssh 与 ssh-agent），或在「设置 → GitLab 登录」中配置该主机的访问令牌后重试。`;
}


function cloneDiagnosis(error: unknown, host: string | null): string {
  const stderr = (error as { stderr?: unknown })?.stderr;
  const detail = typeof stderr === "string" ? stderr : Buffer.isBuffer(stderr) ? stderr.toString("utf8") : "";
  const target = host ?? "仓库";
  if (/Permission denied \(publickey|no such identity|Load key .*No such file|Please make sure you have the correct access rights/i.test(detail)) {
    return `${target} 的 SSH 认证未通过`;
  }
  if (/Host key verification failed/i.test(detail)) {
    return `尚未确认 ${target} 的 SSH 指纹（可先执行 ssh -T git@${target}）`;
  }
  if (/Could not resolve hostname|Connection timed out|Connection refused|Network is unreachable/i.test(detail)) {
    return `无法连接 ${target}`;
  }
  if (/could not read Username|terminal prompts disabled|Authentication failed|HTTP Basic: Access denied/i.test(detail)) {
    return `${target} 拒绝了访问凭据`;
  }
  const fatal = /fatal:\s*(.+)/.exec(detail)?.[1]?.trim();
  if (fatal) return fatal;
  if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return "本机未安装 git";
  return error instanceof Error && error.message ? error.message : "未知原因";
}
