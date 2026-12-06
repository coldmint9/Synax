import type {
  TerminalCapabilities,
  TerminalDrivability,
  TerminalTransport,
} from "../../../../packages/contracts/terminal-session.js";


export interface TransportOpenInput {
  transport: TerminalTransport;
  
  target?: string;
  
  argv?: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  title?: string;
}





export interface TransportLaunch {
  shell: string;
  shellArgs: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  
  title: string;
  
  subtitle: string;
}

export interface TransportProfile {
  readonly id: TerminalTransport;
  readonly drivability: TerminalDrivability;
  readonly capabilities: TerminalCapabilities;
  
  build(input: TransportOpenInput): TransportLaunch | Promise<TransportLaunch>;
}
