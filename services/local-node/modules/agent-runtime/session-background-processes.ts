import { taskWatchOf } from "./background-task-watch.js";
import { terminalManager } from "../../infrastructure/terminals/terminal-manager.js";
import { emitRuntimeBusEvent } from "./runtime-bus-bridge.js";
import { agentRuntimeStore } from "./session-store.js";
import {
  stopRecordedProcess,
  listOwnedProcesses,
  registerAuthoritativeLease,
  type OwnedProcessRecord,
} from "./process-ownership.js";
import { AgentNotFoundError, AgentRuntimeError } from "./runtime-errors.js";
import { backgroundTaskTitle } from "./background-task-title.js";
import {
  dropSessionAsyncCommand,
  listSessionAsyncCommands,
  runningSessionAsyncCommands,
  settleSessionAsyncCommand,
} from "./session-async-commands.js";
import { cancelToolHostCommandTask, toolHostCommandTaskState } from "../../infrastructure/runtime/tool-host-client.js";

export interface SessionBackgroundProcess {
  id: string;
  
  taskTitle: string;
  command: string;
  pid: number | null;
  state: string;
  exitCode: number | null;
  startedAt: string;
  endedAt: string | null;
  watch?: { runId: string; paused: boolean };
  terminalId?: string;
  



  kind?: "terminal" | "service" | "command";
  cwd?: string;
  projectId?: string;
  
  ports?: number[];
}





export function detectServicePorts(command: string): number[] {
  const ports = new Set<number>();
  const add = (value: string | undefined) => {
    const port = Number(value);
    if (Number.isInteger(port) && port >= 1 && port <= 65535) ports.add(port);
  };
  for (const match of command.matchAll(/\bPORT\s*=\s*(\d{1,5})\b/gi))
    add(match[1]);
  for (const match of command.matchAll(/--port[=\s]+(\d{1,5})\b/gi))
    add(match[1]);
  
  for (const match of command.matchAll(
    /(?:^|[\s=])-p\s*(\d{1,5})(?::(\d{1,5}))?\b/g,
  )) {
    add(match[1]);
    add(match[2]);
  }
  for (const match of command.matchAll(
    /\b(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\*):(\d{2,5})\b/gi,
  ))
    add(match[1]);
  for (const match of command.matchAll(/\bhttp\.server\s+(\d{1,5})\b/g))
    add(match[1]);
  return [...ports].sort((a, b) => a - b);
}


function taskTitleOf(title:string|null|undefined,command:string):string {
  const explicit=title?.trim();
  return explicit && explicit!==command.trim() ? explicit : backgroundTaskTitle(command);
}

export async function listSessionBackgroundProcesses(sessionId:string):Promise<SessionBackgroundProcess[]> {
  const session=agentRuntimeStore.getSession(sessionId);
  const terminals=await terminalManager.listAuthoritative(session.projectId);
  const owned=await listOwnedProcesses(sessionId);
  const result:SessionBackgroundProcess[]=terminals.filter(t=>t.ownerSessionId===sessionId).map(t=>{const command=t.command ?? t.title;return {id:t.id,taskTitle:t.kind==='terminal'?command:taskTitleOf(t.title,command),command,pid:t.pid,state:t.state,exitCode:t.exitCode,startedAt:t.startedAt,endedAt:t.endedAt,terminalId:t.id,kind:t.kind,cwd:t.cwd,projectId:t.projectId,ports:t.kind==='service'?detectServicePorts(t.command ?? ''):[]}});
  for(const p of owned) if(p.kind==='background' && !result.some(t=>t.id===p.id)) result.push({id:p.id,taskTitle:backgroundTaskTitle(p.command_label),command:p.command_label,pid:p.pid,state:p.state,exitCode:p.exit_code ?? null,startedAt:p.started_at ?? session.createdAt,endedAt:p.ended_at ?? null,ports:detectServicePorts(p.command_label)});
  
  
  
  
  
  for(const task of listSessionAsyncCommands(sessionId)) {
    if(result.some(t=>t.id===task.id)) continue;
    if(task.state==='running'){
      const host=await toolHostCommandTaskState({sessionId,runId:task.runId,commandTaskId:task.id});
      if(!host.known){
        settleSessionAsyncCommand({sessionId,commandTaskId:task.id,exitCode:null,error:'The tool host that ran this command is gone; its outcome is unknown.'});
        emitRuntimeBusEvent({type:'session_process_changed',sessionId});
      }
    }
    const current=listSessionAsyncCommands(sessionId).find(item=>item.id===task.id);
    if(!current) continue;
    const running=current.state==='running';
    result.push({id:current.id,taskTitle:backgroundTaskTitle(current.command),command:current.command,pid:null,state:running?'running':'closed',exitCode:running?null:current.exitCode,startedAt:current.startedAt,endedAt:current.endedAt,kind:'command'});
  }
  const watch = taskWatchOf(session);
  const target = watch && result.find(item => item.id === watch.processId);
  if (watch && !watch.cancelled && target) target.watch = { runId: watch.runId, paused: Boolean(watch.paused) };
  return result;
}
export async function stopSessionBackgroundProcesses(sessionIds:Iterable<string>):Promise<void> {
  for(const id of new Set(sessionIds)) for(const process of await listSessionBackgroundProcesses(id)) if(process.state!=='closed') await stopSessionBackgroundProcess(id,process.id);
}
export async function stopSessionBackgroundProcess(sessionId:string,processId:string):Promise<void> {
  const session=agentRuntimeStore.getSession(sessionId);
  const terminal=(await terminalManager.listAuthoritative(session.projectId)).find(t=>t.id===processId && (t.ownerSessionId===sessionId || t.kind==='terminal'));
  if(terminal){await terminalManager.stop(processId);return;}
  const record=(await listOwnedProcesses(sessionId)).find(p=>p.id===processId && p.kind==='background');
  if(!record){
    
    
    const task=listSessionAsyncCommands(sessionId).find(item=>item.id===processId);
    if(task){
      const result=await cancelToolHostCommandTask({sessionId,runId:task.runId,commandTaskId:task.id});
      if(!result.cancelled)
        throw new AgentRuntimeError(`The tool host did not stop this command (${result.error ?? 'unknown reason'}).`,'PROCESS_CANCEL_FAILED',409);
      settleSessionAsyncCommand({sessionId,commandTaskId:task.id,exitCode:null,error:result.error ?? 'Stopped from the background task panel.'});
      return;
    }
    throw new AgentNotFoundError(processId);
  }
  registerAuthoritativeLease(record);
  if(!await stopRecordedProcess(record)) throw new AgentRuntimeError('The service could not be identified or its termination confirmed.','PROCESS_STOP_UNCONFIRMED',409);
}
export async function deleteSessionBackgroundProcess(sessionId:string,processId:string):Promise<void> {
  const session=agentRuntimeStore.getSession(sessionId);
  const terminal=(await terminalManager.listAuthoritative(session.projectId)).find(t=>t.id===processId && (t.ownerSessionId===sessionId || t.kind==='terminal'));
  if(terminal){if(terminal.state!=='closed')await terminalManager.stop(processId);await terminalManager.remove(processId);}
  else if((await listOwnedProcesses(sessionId)).some(p=>p.id===processId && p.state!=='closed')) throw new AgentRuntimeError('Stop the service before deleting its record.','PROCESS_STILL_RUNNING',409);
  else if(!dropSessionAsyncCommand(sessionId,processId) && listSessionAsyncCommands(sessionId).some(task=>task.id===processId)) throw new AgentRuntimeError('The async command is still running; its record can be deleted once it settles.','PROCESS_STILL_RUNNING',409);
  emitRuntimeBusEvent({type:'session_process_changed',sessionId});
}








export async function sessionHasLiveAsyncCommand(sessionId:string):Promise<boolean>{
  let live=false;
  for(const task of runningSessionAsyncCommands(sessionId)){
    if(task.state!=='running') continue;
    const host=await toolHostCommandTaskState({sessionId,runId:task.runId,commandTaskId:task.id});
    if(!host.known){
      settleSessionAsyncCommand({sessionId,commandTaskId:task.id,exitCode:null,error:'The tool host that ran this command is gone; its outcome is unknown.'});
      emitRuntimeBusEvent({type:'session_process_changed',sessionId});
      continue;
    }
    live ||= task.state === 'running';
  }
  return live;
}
