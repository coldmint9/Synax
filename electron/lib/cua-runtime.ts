import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { app, systemPreferences } from 'electron';
import {
  CUA_GENERATION_FLAG,
  COMPUTER_USE_HELPER_BUNDLE_ID,
  CUA_HELPER_RESOURCE_DIR,
  CUA_SDK_VERSION,
  CUA_VERSION_FLAG,
  readComputerUseEnv,
} from './cua-helper-contracts.js';

const execFileAsync = promisify(execFile);

export { CUA_SDK_VERSION };

export type CuaRuntimeStatus =
  | 'idle'
  | 'starting'
  | 'ready'
  | 'restarting'
  | 'unavailable'
  | 'stopped';





export type CuaDiagnostics = (
  event: string,
  detail?: Record<string, unknown>,
) => void;





export interface CuaRuntimeConnection {
  generation: string;
  mcp: {
    command: string;
    args: string[];
    environment: Array<{ name: string; value: string }>;
  };
}

export interface CuaHelperLaunch {
  command: string;
  
  commandCandidates: string[];
  baseArgs: string[];
  environment: Array<{ name: string; value: string }>;
  
  driverPath: string;
  helperRoot: string;
  
  artifactPath?: string;
}

export interface CuaPermissionStatus {
  accessibility: boolean | null;
  screenRecording: boolean | null;
  error: string | null;
}

function environmentEntries(
  values: Record<string, string | undefined>,
): Array<{ name: string; value: string }> {
  return Object.entries(values)
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
    .map(([name, value]) => ({ name, value }));
}

export function driverExecutableName(platform: NodeJS.Platform): string {
  return platform === 'win32' ? 'cua-driver.exe' : 'cua-driver';
}









export function resolveHelperLaunch(options: {
  platform: NodeJS.Platform;
  isPackaged: boolean;
  appPath: string;
  resourcesPath: string;
  env: NodeJS.ProcessEnv;
}): CuaHelperLaunch {
  const { platform, isPackaged, appPath, resourcesPath, env } = options;
  const helperRoot = path.join(
    isPackaged ? resourcesPath : appPath,
    CUA_HELPER_RESOURCE_DIR,
  );
  const driverOverride = readComputerUseEnv('driverPath', env)?.trim();
  const driverPath = driverOverride
    ? path.resolve(driverOverride)
    : isPackaged
      ? path.join(resourcesPath, 'cua-driver', driverExecutableName(platform))
      : path.join(appPath, 'dist', 'cua-driver', driverExecutableName(platform));

  const shared = environmentEntries({
    SYNAX_COMPUTER_USE_HELPER_ROOT: helperRoot,
    SYNAX_COMPUTER_USE_BUNDLE_ID: COMPUTER_USE_HELPER_BUNDLE_ID,
    SYNAX_COMPUTER_USE_DRIVER_PATH: driverPath,
  });

  const override = readComputerUseEnv('helperPath', env)?.trim();
  if (override) {
    if (!path.isAbsolute(override))
      throw new Error('SYNAX_COMPUTER_USE_HELPER_PATH must be an absolute path');
    return override.endsWith('.cjs') || override.endsWith('.js')
      ? {
          command: process.execPath,
          commandCandidates: [process.execPath],
          baseArgs: [override],
          environment: environmentEntries({
            ELECTRON_RUN_AS_NODE: '1',
            ...Object.fromEntries(shared.map(({ name, value }) => [name, value])),
          }),
          driverPath,
          helperRoot,
          artifactPath: override,
        }
      : {
          command: override,
          commandCandidates: [override],
          baseArgs: [],
          environment: shared,
          driverPath,
          helperRoot,
        };
  }

  const bundle = path.join(helperRoot, 'computer-use-helper.cjs');
  return {
    command: process.execPath,
    commandCandidates: [process.execPath],
    baseArgs: [bundle],
    environment: environmentEntries({
      ELECTRON_RUN_AS_NODE: '1',
      ...Object.fromEntries(shared.map(({ name, value }) => [name, value])),
    }),
    driverPath,
    helperRoot,
    artifactPath: bundle,
  };
}

async function assertReadable(target: string, label: string): Promise<void> {
  try {
    await fs.access(
      target,
      process.platform === 'win32' ? constants.F_OK : constants.X_OK,
    );
  } catch {
    throw new Error(`${label} is unavailable: ${target}`);
  }
}


async function resolveHelperCommand(launch: CuaHelperLaunch): Promise<string> {
  if (launch.artifactPath) {
    try {
      await fs.access(launch.artifactPath, constants.F_OK);
      return launch.command;
    } catch {
      throw new Error(`Synax Computer Use helper is unavailable: ${launch.artifactPath}`);
    }
  }
  for (const candidate of launch.commandCandidates) {
    try {
      await fs.access(
        candidate,
        process.platform === 'win32' ? constants.F_OK : constants.X_OK,
      );
      return candidate;
    } catch {
      
    }
  }
  throw new Error(
    `Synax Computer Use helper is unavailable: ${launch.commandCandidates.join(', ')}`,
  );
}









export class CuaRuntimeManager {
  private connection: CuaRuntimeConnection | null = null;
  private pending: Promise<CuaRuntimeConnection | null> | null = null;
  private currentStatus: CuaRuntimeStatus = 'idle';
  private lastError: string | null = null;
  private stopped = false;

  constructor(
    private readonly onConnection: (connection: CuaRuntimeConnection | null) => void,
    private readonly record: CuaDiagnostics = () => {},
  ) {}

  status(): { state: CuaRuntimeStatus; error: string | null } {
    return { state: this.currentStatus, error: this.lastError };
  }

  async permissions(): Promise<CuaPermissionStatus> {
    if (process.platform !== 'darwin')
      return { accessibility: null, screenRecording: null, error: null };
    try {
      return {
        
        
        accessibility: systemPreferences.isTrustedAccessibilityClient(false),
        screenRecording:
          systemPreferences.getMediaAccessStatus('screen') === 'granted',
        error: null,
      };
    } catch (error) {
      return {
        accessibility: null,
        screenRecording: null,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  start(): Promise<CuaRuntimeConnection | null> {
    if (this.stopped) return Promise.resolve(null);
    if (this.connection) return Promise.resolve(this.connection);
    if (this.pending) return this.pending;
    this.currentStatus = 'starting';
    this.pending = this.launch()
      .catch((error: unknown) => {
        this.currentStatus = 'unavailable';
        this.lastError = error instanceof Error ? error.message : String(error);
        console.warn('[cua] helper unavailable:', this.lastError);
        this.record('cua.unavailable', { error: this.lastError });
        return null;
      })
      .finally(() => {
        this.pending = null;
      });
    return this.pending;
  }

  private async launch(): Promise<CuaRuntimeConnection> {
    const launch = resolveHelperLaunch({
      platform: process.platform,
      isPackaged: app.isPackaged,
      appPath: app.getAppPath(),
      resourcesPath: (process as NodeJS.Process & { resourcesPath?: string })
        .resourcesPath ?? path.join(app.getAppPath(), 'resources'),
      env: process.env,
    });
    const command = await resolveHelperCommand(launch);
    await assertReadable(launch.driverPath, 'Cua Driver binary');
    await this.assertHelperVersion(command, launch);
    if (this.stopped) throw new Error('Computer Use helper supervisor stopped during startup');

    const generation = randomUUID();
    const connection: CuaRuntimeConnection = {
      generation,
      mcp: {
        command,
        args: [...launch.baseArgs, CUA_GENERATION_FLAG, generation],
        environment: launch.environment,
      },
    };
    this.connection = connection;
    this.currentStatus = 'ready';
    this.lastError = null;
    this.record('cua.ready', { generation });
    this.onConnection(connection);
    return connection;
  }

  
  private async assertHelperVersion(
    command: string,
    launch: CuaHelperLaunch,
  ): Promise<void> {
    let stdout: string;
    try {
      const result = await execFileAsync(
        command,
        [...launch.baseArgs, CUA_VERSION_FLAG],
        {
          timeout: 5_000,
          env: {
            ...process.env,
            ...Object.fromEntries(
              launch.environment.map(({ name, value }) => [name, value]),
            ),
          },
        },
      );
      stdout = result.stdout;
    } catch (error) {
      throw new Error(
        `Synax Computer Use helper failed to report its version: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    const found = /\bsynax-cua\s+(\d+\.\d+\.\d+)\b/.exec(stdout)?.[1];
    if (found !== CUA_SDK_VERSION)
      throw new Error(
        `Synax Computer Use helper ${found ?? 'unknown'} is incompatible with the bundled Cua Driver SDK ${CUA_SDK_VERSION}`,
      );
  }

  
  async restart(): Promise<CuaRuntimeConnection | null> {
    if (this.stopped) return null;
    this.currentStatus = 'restarting';
    this.connection = null;
    this.onConnection(null);
    await this.pending;
    if (this.stopped) return null;
    return this.start();
  }

  



  markUnavailable(error: string): void {
    if (this.stopped || !this.connection) return;
    this.connection = null;
    this.currentStatus = 'unavailable';
    this.lastError = error;
    this.record('cua.session_lost', { error });
    this.onConnection(null);
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.connection = null;
    this.onConnection(null);
    await this.pending;
    this.currentStatus = 'stopped';
  }
}
