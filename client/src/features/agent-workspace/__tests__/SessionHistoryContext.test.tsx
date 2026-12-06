import { act,render,fireEvent,screen,waitFor } from '@testing-library/react';
import { beforeEach,afterEach,describe,expect,it,vi } from 'vitest';
import { useState } from 'react';
import { SessionHistoryProvider,useSessionHistory } from '../SessionHistoryContext';
import { TurnBody } from '../TurnBody';
import { UserMessageBlock } from '../UserMessageBlock';
import { conversationHistoryApi } from '../../../adapters/transport/conversationHistory';
import { useShellStore } from '../../../shared/state/shellStore';
import { useNotificationStore } from '../../../shared/state/notificationStore';
import { useAgentSessionStore } from '../state/agentSessionStore';
import type { AgentRuntimeMessage, AgentSession } from '../../../adapters/transport/agentRuntime';
const { navigate } = vi.hoisted(() => ({ navigate: vi.fn() }));
vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useNavigate: () => navigate,
}));
vi.mock('../useConversationHistoryVisit',()=>({useConversationHistoryVisit:vi.fn()}));
vi.mock('../../../adapters/transport/runtimeEventBus',()=>({subscribe:()=>()=>{}}));
vi.mock('../../../adapters/transport/conversationHistory',async(importOriginal)=>({...(await importOriginal<Record<string,unknown>>()),conversationHistoryApi:{list:vi.fn(),preview:vi.fn(),apply:vi.fn(),edit:vi.fn()}}));
const cp={id:'cp',kind:'reply' as const,messageId:'msg',stepId:null,available:true,reason:null,hasLaterHistory:true,initialInput:false};
const session={id:'s',status:'completed',sessionMetadata:{backend:{id:'native'}}} as unknown as AgentSession;
const NON_TERMINAL_STATUSES=['stopping','queued','running','waiting_permission','waiting_input','paused'] as const;
const TERMINAL_STATUSES=['completed','failed','cancelled','interrupted'] as const;
function Trigger({action='rollback'}: {action?: 'rollback' | 'edit'}){const history=useSessionHistory();return <button onClick={()=>void (action === 'edit' ? history?.edit('msg','Edited') : history?.request(action,cp,'Edited'))}>Open</button>;}
function ForkTrigger({mode='new_worktree'}:{mode?:'new_worktree'|'reuse_worktree'}){const history=useSessionHistory();return <button disabled={Boolean(history?.busy)} onClick={()=>void history?.request('fork',cp,undefined,mode)}>{`Fork ${mode}`}</button>;}
beforeEach(()=>{
 vi.clearAllMocks();useShellStore.setState(s=>({preferences:{...s.preferences,locale:'zh'}}));
 useAgentSessionStore.setState({sessions:[],childSessions:{}});
 vi.mocked(conversationHistoryApi.list).mockResolvedValue({sessionId:'s',revision:0,reason:null,checkpoints:[cp]});
 vi.mocked(conversationHistoryApi.preview).mockImplementation(async(_session,_checkpoint,_action,mode='session')=>({checkpointId:'cp',revision:0,removedMessages:2,files:[],exclusions:'',warnings:[],preservedFiles:[{root:'/project',path:'committed.ts',kind:'committed',reason:'Committed'}],conflicts:mode === 'session_and_workspace'?[{root:'/project',path:'manual.ts',reason:'Human edit'}]:[],canApply:mode !== 'session_and_workspace'}));
 vi.mocked(conversationHistoryApi.apply).mockResolvedValue({sessionId:'s',revision:1});
 vi.mocked(conversationHistoryApi.edit).mockResolvedValue({sessionId:'s',revision:1});
 vi.spyOn(useAgentSessionStore.getState(),'cancelSessionRun').mockResolvedValue();
 vi.spyOn(useAgentSessionStore.getState(),'openPanel').mockImplementation(()=>{});
 vi.spyOn(useAgentSessionStore.getState(),'resetConversationHistory').mockImplementation(()=>{});
 vi.spyOn(useAgentSessionStore.getState(),'refreshSessions').mockResolvedValue();vi.spyOn(useAgentSessionStore.getState(),'refreshDetail').mockResolvedValue();
});
afterEach(()=>vi.restoreAllMocks());
describe('history impact confirmation',()=>{
 it.each([...NON_TERMINAL_STATUSES,...TERMINAL_STATUSES])('hides editing for a %s child while preserving its message and copy action',async(status)=>{
   const child={...session,id:'child',parentSessionId:'parent',status};
   vi.mocked(conversationHistoryApi.list).mockResolvedValue({sessionId:child.id,revision:0,reason:null,checkpoints:[]});
   render(<SessionHistoryProvider session={child} messages={[]}>
     <UserMessageBlock messageId="msg" content="Delegated task"/>
     <Trigger action="edit"/>
   </SessionHistoryProvider>);
   expect(screen.getByText('Delegated task')).toBeInTheDocument();
   expect(screen.getByRole('button',{name:'复制'})).toBeInTheDocument();
   expect(screen.queryByRole('button',{name:'编辑消息'})).not.toBeInTheDocument();
   await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Open'})));
   expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
   expect(conversationHistoryApi.edit).not.toHaveBeenCalled();
   expect(useAgentSessionStore.getState().cancelSessionRun).not.toHaveBeenCalled();
 });
 it('keeps compressed input readable but disables editing and rejects resubmission',async()=>{
   vi.mocked(conversationHistoryApi.list).mockResolvedValue({sessionId:'s',revision:4,reason:null,
     checkpoints:[{...cp,kind:'input',available:false,canRollback:false,reason:'READ_ONLY_HISTORY: compacted'}]});
   render(<SessionHistoryProvider session={session} messages={[{id:'msg',role:'user',metadata:{}} as AgentRuntimeMessage]}>
     <UserMessageBlock messageId="msg" content="Original user requirement"/>
   </SessionHistoryProvider>);
   await waitFor(()=>expect(screen.getByRole('button',{name:'编辑消息'})).toHaveAttribute('aria-disabled','true'));
   fireEvent.click(screen.getByRole('button',{name:'编辑消息'}));
   expect(screen.getByText('Original user requirement')).toBeInTheDocument();
   expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
   expect(conversationHistoryApi.edit).not.toHaveBeenCalled();
 });
 function Reply(){return <TurnBody entryId="reply" turn={{stepId:'step',index:0,status:'completed',duration:null,completedAt:null,blocks:[{type:'text',content:'Reply',messageId:'msg'}]}}/>;}
 it('does not invent fork-only checkpoints when an ordinary session has no saved boundaries',async()=>{
   vi.mocked(conversationHistoryApi.list).mockResolvedValue({sessionId:'s',revision:0,rollbackEnabled:false,reason:null,checkpoints:[]});
   const messages=[{id:'msg',role:'assistant',stepId:'step',metadata:{}}] as AgentRuntimeMessage[];
   function Availability(){const value=useSessionHistory();return <output aria-label="availability">{JSON.stringify({checkpoint:value?.checkpoint('msg','step')??null,reason:value?.reason,forkReason:value?.forkReason})}</output>;}
   render(<SessionHistoryProvider session={session} messages={messages}><Availability/><Reply/></SessionHistoryProvider>);
   await waitFor(()=>expect(conversationHistoryApi.list).toHaveBeenCalled());
   await waitFor(()=>expect(screen.getByRole('status',{name:'availability'})).toHaveTextContent('{"checkpoint":null,"reason":null,"forkReason":null}'));
   expect(screen.queryByText(/分叉会话不支持回滚/)).not.toBeInTheDocument();
   expect(conversationHistoryApi.preview).not.toHaveBeenCalled();
 });
 it('allows a saved checkpoint in a fork to reach the rollback preview',async()=>{
   const forked={...session,sessionMetadata:{...session.sessionMetadata,forkedFromSessionId:'source'}};
   render(<SessionHistoryProvider session={forked} messages={[]}><Trigger/></SessionHistoryProvider>);
   await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Open'})));
   await waitFor(()=>expect(conversationHistoryApi.preview).toHaveBeenCalledWith('s','cp','rollback','session'));
 });
 it('refuses rollback on a stored checkpoint that is unavailable',async()=>{
   vi.mocked(conversationHistoryApi.list).mockResolvedValue({sessionId:'s',revision:0,reason:null,checkpoints:[{...cp,canRollback:false,reason:'检查点暂不可用'}]});
   function Availability(){const value=useSessionHistory();return <output aria-label="availability">{JSON.stringify({checkpoint:value?.checkpoint('msg')??null})}</output>;}
   render(<SessionHistoryProvider session={session} messages={[]}><Availability/><Trigger/></SessionHistoryProvider>);
   await waitFor(()=>expect(screen.getByRole('status',{name:'availability'})).toHaveTextContent('"canRollback":false'));
   await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Open'})));
   expect(conversationHistoryApi.preview).not.toHaveBeenCalled();
 });
 it('confirms irreversible trimming without exposing file restoration',async()=>{
   function Trim(){const history=useSessionHistory();return <button onClick={()=>void history?.request('rollback',{...cp,destructive:true})}>Trim</button>;}
   render(<SessionHistoryProvider session={session} messages={[]}><Trim/></SessionHistoryProvider>);
   fireEvent.click(screen.getByRole('button',{name:'Trim'}));
   await waitFor(()=>expect(conversationHistoryApi.preview).toHaveBeenCalledWith('s','cp','rollback','session'));
   expect(screen.queryByRole('radio')).not.toBeInTheDocument();
   expect(screen.getByText(/后续消息和执行记录将被永久删除/)).toBeInTheDocument();
   fireEvent.click(screen.getByRole('button',{name:'永久截取到此处'}));
   await waitFor(()=>expect(conversationHistoryApi.apply).toHaveBeenCalledWith('s','rollback',expect.objectContaining({mode:'session'})));
 });
 it('shows committed-file preservation and allows conversation-only trimming through a conflict',async()=>{
   render(<SessionHistoryProvider session={session} messages={[]}><Trigger/></SessionHistoryProvider>);
   fireEvent.click(screen.getByRole('button',{name:'Open'}));
   expect(await screen.findByText('仅裁剪会话历史，已有工作目录中的文件保持不变。')).toBeInTheDocument();
   expect(screen.queryByText(/变更不在回滚范围/)).not.toBeInTheDocument();
   expect(screen.getByRole('button',{name:'回滚到此处'})).not.toBeDisabled();
   fireEvent.click(await screen.findByRole('radio',{name:'会话记录 + 工作区'}));
   expect(screen.getByTestId('workspace-overwrite-warning')).toBeInTheDocument();
   await waitFor(()=>expect(conversationHistoryApi.preview).toHaveBeenLastCalledWith('s','cp','rollback','session_and_workspace'));
   await waitFor(()=>expect(screen.getByRole('button',{name:'回滚到此处'})).toBeDisabled());
   fireEvent.click(screen.getByRole('radio',{name:'仅会话记录'}));
   await waitFor(()=>expect(screen.getByRole('button',{name:'回滚到此处'})).not.toBeDisabled());
   fireEvent.click(screen.getByRole('button',{name:'回滚到此处'}));
   await waitFor(()=>expect(conversationHistoryApi.apply).toHaveBeenCalledWith('s','rollback',expect.objectContaining({mode:'session'})));
 });
 it('restricts reconstructed checkpoints to conversation-only rollback',async()=>{
   function Reconstructed(){const history=useSessionHistory();return <button onClick={()=>void history?.request('rollback',{...cp,transcriptOnly:true})}>Restore imported</button>;}
   render(<SessionHistoryProvider session={session} messages={[]}><Reconstructed/></SessionHistoryProvider>);
   fireEvent.click(screen.getByRole('button',{name:'Restore imported'}));
   await waitFor(()=>expect(conversationHistoryApi.preview).toHaveBeenCalledWith('s','cp','rollback','session'));
   expect(screen.getByRole('radio',{name:'会话记录 + 工作区'})).toBeDisabled();
   expect(screen.getByRole('radio',{name:'仅会话记录'})).toBeChecked();
   expect(screen.getByText(/此边界由旧消息补建/)).toBeInTheDocument();
   fireEvent.click(screen.getByRole('button',{name:'回滚到此处'}));
   await waitFor(()=>expect(conversationHistoryApi.apply).toHaveBeenCalledWith('s','rollback',expect.objectContaining({mode:'session'})));
 });
 it('submits edits without opening a confirmation modal',async()=>{
   render(<SessionHistoryProvider session={session} messages={[]}><Trigger action="edit"/></SessionHistoryProvider>);
   fireEvent.click(screen.getByRole('button',{name:'Open'}));
   await waitFor(()=>expect(conversationHistoryApi.edit).toHaveBeenCalledWith('s',expect.objectContaining({messageId:'msg',message:'Edited'})));
   expect(screen.queryByText('编辑并重新发送')).not.toBeInTheDocument();
 });
 it('flags expired file history as out of scope without spelling out the rule',async()=>{
   vi.mocked(conversationHistoryApi.preview).mockResolvedValue({checkpointId:'cp',revision:0,removedMessages:2,files:[],conflicts:[],exclusions:'',warnings:[],preservedFiles:[{root:'/project',path:'expired.ts',kind:'expired',reason:'Expired'}],canApply:true});
   render(<SessionHistoryProvider session={session} messages={[]}><Trigger/></SessionHistoryProvider>);fireEvent.click(screen.getByRole('button',{name:'Open'}));
   await waitFor(()=>expect(conversationHistoryApi.preview).toHaveBeenCalled());
   expect(screen.queryByText('另有 1 项变更不在回滚范围，将保留。')).not.toBeInTheDocument();
 });
 it.each(['reuse_worktree','new_worktree'] as const)('forks with %s without a confirmation dialog', async (mode) => {
   render(<SessionHistoryProvider session={session} messages={[]}><ForkTrigger mode={mode}/></SessionHistoryProvider>);
   expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
   expect(conversationHistoryApi.preview).not.toHaveBeenCalled();
   await act(async()=>fireEvent.click(screen.getByRole('button',{name:`Fork ${mode}`})));
   await waitFor(()=>expect(conversationHistoryApi.preview).toHaveBeenCalledWith('s','cp','fork',false,mode));
   await waitFor(()=>expect(conversationHistoryApi.apply).toHaveBeenCalledWith('s','fork',expect.objectContaining({workspaceMode:mode,includeFiles:false})));
   expect(conversationHistoryApi.apply).toHaveBeenCalledOnce();
   await waitFor(()=>expect(useAgentSessionStore.getState().openPanel).toHaveBeenCalledWith('s'));
 });
 it('keeps the fork action on the newest reply while its rollback stays blocked', async () => {
   vi.mocked(conversationHistoryApi.list).mockResolvedValue({sessionId:'s',revision:0,reason:null,
     checkpoints:[{...cp,canRollback:false,hasLaterHistory:false,
       reason:'HISTORY_LATEST_NODE: the latest history node cannot be rolled back.'}]});
   render(<SessionHistoryProvider session={session} messages={[]}><Trigger/><ForkTrigger mode="reuse_worktree"/></SessionHistoryProvider>);
   await waitFor(()=>expect(conversationHistoryApi.list).toHaveBeenCalled());
   await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Open'})));
   expect(conversationHistoryApi.preview).not.toHaveBeenCalled();
   await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Fork reuse_worktree'})));
   await waitFor(()=>expect(conversationHistoryApi.preview).toHaveBeenCalledWith('s','cp','fork',false,'reuse_worktree'));
 });
 it('moves the route to the fork it just created', async () => {
   const source={...session,projectId:'p1'} as unknown as AgentSession;
   render(<SessionHistoryProvider session={source} messages={[]}><ForkTrigger mode="new_worktree"/></SessionHistoryProvider>);
   await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Fork new_worktree'})));
   await waitFor(()=>expect(navigate).toHaveBeenCalledWith('/projects/p1/sessions?session=s'));
 });
 it('explains a compacted history instead of ignoring the fork click', async () => {
   vi.mocked(conversationHistoryApi.list).mockResolvedValue({sessionId:'s',revision:0,reason:null,
     readOnlyMessageIds:['msg'],checkpoints:[cp]});
   render(<SessionHistoryProvider session={session} messages={[]}><ForkTrigger mode="reuse_worktree"/></SessionHistoryProvider>);
   await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Fork reuse_worktree'})));
   await waitFor(()=>expect(useNotificationStore.getState().notifications
     .some(notification=>notification.message.includes('压缩'))).toBe(true));
   expect(conversationHistoryApi.preview).not.toHaveBeenCalled();
 });
 it('reports a checkpoint it cannot resolve instead of failing silently', async () => {
   vi.mocked(conversationHistoryApi.list).mockResolvedValue({sessionId:'s',revision:0,reason:null,checkpoints:[]});
   render(<SessionHistoryProvider session={session} messages={[]}><ForkTrigger mode="new_worktree"/></SessionHistoryProvider>);
   await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Fork new_worktree'})));
   await waitFor(()=>expect(useNotificationStore.getState().notifications
     .some(notification=>notification.message.includes('检查点'))).toBe(true));
   expect(conversationHistoryApi.preview).not.toHaveBeenCalled();
 });
 it('rejects an invalid preview without applying and allows a retry', async () => {
   vi.mocked(conversationHistoryApi.preview).mockResolvedValueOnce({checkpointId:'cp',revision:0,removedMessages:0,files:[],conflicts:[{root:'/project',path:'',reason:'Unavailable'}],exclusions:'',canApply:false});
   render(<SessionHistoryProvider session={session} messages={[]}><ForkTrigger mode="new_worktree"/><ForkTrigger mode="reuse_worktree"/></SessionHistoryProvider>);
   await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Fork new_worktree'})));
   expect(conversationHistoryApi.apply).not.toHaveBeenCalled();
   await waitFor(()=>expect(screen.getByRole('button',{name:'Fork reuse_worktree'})).not.toBeDisabled());
   await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Fork reuse_worktree'})));
   await waitFor(()=>expect(conversationHistoryApi.apply).toHaveBeenCalledOnce());
 });
 it('ignores a stale preview after changing sessions', async () => {
   let resolve!: (value: Awaited<ReturnType<typeof conversationHistoryApi.preview>>) => void;
   vi.mocked(conversationHistoryApi.preview).mockImplementationOnce(()=>new Promise(r=>{resolve=r;}));
   const view=render(<SessionHistoryProvider session={session} messages={[]}><ForkTrigger mode="new_worktree"/></SessionHistoryProvider>);
   await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Fork new_worktree'})));
   await waitFor(()=>expect(conversationHistoryApi.preview).toHaveBeenCalledOnce());
   view.rerender(<SessionHistoryProvider session={{...session,id:'other'}} messages={[]}><ForkTrigger mode="new_worktree"/></SessionHistoryProvider>);
   await act(async()=>{resolve({checkpointId:'cp',revision:0,removedMessages:0,files:[],conflicts:[],exclusions:'',canApply:true});});
   expect(conversationHistoryApi.apply).not.toHaveBeenCalled();
   expect(useAgentSessionStore.getState().openPanel).not.toHaveBeenCalled();
 });
 it('guards rapid duplicate mode submissions while the first preview is pending', async () => {
   let resolve!: (value: Awaited<ReturnType<typeof conversationHistoryApi.preview>>) => void;
   vi.mocked(conversationHistoryApi.preview).mockImplementationOnce(()=>new Promise(r=>{resolve=r;}));
   function DoubleTrigger(){const h=useSessionHistory();return <button onClick={()=>{void h?.request('fork',cp,undefined,'new_worktree');void h?.request('fork',cp,undefined,'reuse_worktree');}}>Double</button>;}
   render(<SessionHistoryProvider session={session} messages={[]}><DoubleTrigger/></SessionHistoryProvider>);
   fireEvent.click(screen.getByRole('button',{name:'Double'}));
   await waitFor(()=>expect(conversationHistoryApi.preview).toHaveBeenCalledOnce());
   await act(async()=>{resolve({checkpointId:'cp',revision:0,removedMessages:0,files:[],conflicts:[],exclusions:'',canApply:true});});
   expect(conversationHistoryApi.apply).toHaveBeenCalledOnce();
 });
 it.each(NON_TERMINAL_STATUSES)('offers no edit action on a %s session while keeping copy', async (status) => {
   const stop=vi.spyOn(useAgentSessionStore.getState(),'cancelSessionRun').mockResolvedValue();
   vi.mocked(conversationHistoryApi.list).mockResolvedValue({
     sessionId:'s',revision:0,reason:'Stop the session and its agents before changing history.',
     stopRequired:true,forkReason:null,checkpoints:[{...cp,kind:'input' as const}],
   });
   render(<SessionHistoryProvider session={{...session,status}} messages={[]}><UserMessageBlock messageId="msg" content="Original"/></SessionHistoryProvider>);
   await act(async()=>{await Promise.resolve();});
   expect(screen.getByText('Original')).toBeInTheDocument();
   expect(screen.queryByRole('button',{name:'编辑消息'})).not.toBeInTheDocument();
   expect(screen.getByRole('button',{name:'复制'})).toBeInTheDocument();
   expect(stop).not.toHaveBeenCalled();
 });
 it.each(TERMINAL_STATUSES)('offers the edit action on a %s session and resends without stopping it', async (status) => {
   const stop=vi.spyOn(useAgentSessionStore.getState(),'cancelSessionRun').mockResolvedValue();
   render(<SessionHistoryProvider session={{...session,status}} messages={[]}><UserMessageBlock messageId="msg" content="Original"/></SessionHistoryProvider>);
   await act(async()=>{await Promise.resolve();});
   const edit=screen.getByRole('button',{name:'编辑消息'});
   expect(edit).not.toHaveAttribute('aria-disabled','true');
   fireEvent.click(edit);
   fireEvent.change(screen.getByRole('textbox',{name:'编辑已发送消息'}),{target:{value:'Updated'}});
   fireEvent.click(screen.getByRole('button',{name:'发送'}));
   await waitFor(()=>expect(conversationHistoryApi.edit).toHaveBeenCalledWith('s',expect.objectContaining({messageId:'msg',message:'Updated'})));
   expect(stop).not.toHaveBeenCalled();
 });
 it('reveals the edit action only once the running session completes', async () => {
   const view=render(<SessionHistoryProvider session={{...session,status:'running'}} messages={[]}><UserMessageBlock messageId="msg" content="Original"/></SessionHistoryProvider>);
   await act(async()=>{await Promise.resolve();});
   expect(screen.queryByRole('button',{name:'编辑消息'})).not.toBeInTheDocument();
   expect(screen.getByRole('button',{name:'复制'})).toBeInTheDocument();
   view.rerender(<SessionHistoryProvider session={{...session,status:'completed'}} messages={[]}><UserMessageBlock messageId="msg" content="Original"/></SessionHistoryProvider>);
   await waitFor(()=>expect(screen.getByRole('button',{name:'编辑消息'})).not.toHaveAttribute('aria-disabled','true'));
   fireEvent.click(screen.getByRole('button',{name:'编辑消息'}));
   expect(screen.getByRole('textbox',{name:'编辑已发送消息'})).toHaveValue('Original');
 });
 it('stops a running session before rollback preview, then applies only after confirmation', async () => {
   const running={...session,status:'running' as const};
   const calls:string[]=[];
   vi.mocked(conversationHistoryApi.list).mockResolvedValue({
     sessionId:'s',revision:0,reason:'Stop the session and its agents before changing history.',
     stopRequired:true,forkReason:null,checkpoints:[cp],
   });
   vi.spyOn(useAgentSessionStore.getState(),'cancelSessionRun').mockImplementation(async()=>{calls.push('stop');});
   vi.mocked(conversationHistoryApi.preview).mockImplementation(async()=>{
     calls.push('preview');
     return {checkpointId:'cp',revision:0,removedMessages:1,files:[],conflicts:[],
       exclusions:'',canApply:true};
   });
   render(<SessionHistoryProvider session={running} messages={[]}><Trigger/></SessionHistoryProvider>);
   fireEvent.click(screen.getByRole('button',{name:'Open'}));
   await waitFor(()=>expect(calls).toContain('preview'));
   expect(calls).toEqual(['stop','preview']);
   expect(conversationHistoryApi.apply).not.toHaveBeenCalled();
   fireEvent.click(screen.getByRole('button',{name:'回滚到此处'}));
   await waitFor(()=>expect(conversationHistoryApi.apply).toHaveBeenCalledWith('s','rollback',expect.anything()));
 });
 it('stops a running session before sending an edit without a checkpoint preview', async () => {
   const running={...session,status:'running' as const};
   const calls:string[]=[];
   vi.spyOn(useAgentSessionStore.getState(),'cancelSessionRun').mockImplementation(async()=>{calls.push('stop');});
   vi.mocked(conversationHistoryApi.preview).mockImplementation(async()=>{
     calls.push('preview');
     return {checkpointId:'cp',revision:0,removedMessages:1,files:[],conflicts:[],
       exclusions:'',canApply:true};
   });
   vi.mocked(conversationHistoryApi.edit).mockImplementation(async()=>{
     calls.push('apply');
     return {sessionId:'s',revision:1};
   });
   render(<SessionHistoryProvider session={running} messages={[]}><Trigger action="edit"/></SessionHistoryProvider>);
   expect(calls).toEqual([]);
   fireEvent.click(screen.getByRole('button',{name:'Open'}));
   await waitFor(()=>expect(calls).toEqual(['stop','apply']));
 });
 it('allows forking a running source without stopping it', async () => {
   const running={...session,status:'running' as const};
   vi.mocked(conversationHistoryApi.list).mockResolvedValue({
     sessionId:'s',revision:0,reason:'Stop the session and its agents before changing history.',
     stopRequired:true,forkReason:null,checkpoints:[cp],
   });
   function Availability(){const value=useSessionHistory();return <output aria-label="availability">{JSON.stringify({reason:value?.reason,forkReason:value?.forkReason})}</output>;}
   render(<SessionHistoryProvider session={running} messages={[]}><Availability/><ForkTrigger mode="reuse_worktree"/></SessionHistoryProvider>);
   await waitFor(()=>expect(screen.getByRole('status',{name:'availability'})).toHaveTextContent('"forkReason":null'));
   expect(screen.getByRole('status',{name:'availability'})).toHaveTextContent('"reason":null');
   fireEvent.click(screen.getByRole('button',{name:'Fork reuse_worktree'}));
   await waitFor(()=>expect(conversationHistoryApi.preview).toHaveBeenCalledWith('s','cp','fork',false,'reuse_worktree'));
   expect(useAgentSessionStore.getState().cancelSessionRun).not.toHaveBeenCalled();
 });
 it('stops before editing and never applies when stopping fails', async () => {
   const running={...session,status:'running' as const};
   const stop=vi.spyOn(useAgentSessionStore.getState(),'cancelSessionRun').mockRejectedValueOnce(new Error('Stop failed'));
   render(<SessionHistoryProvider session={running} messages={[]}><Trigger action="edit"/></SessionHistoryProvider>);
   fireEvent.click(screen.getByRole('button',{name:'Open'}));
   await waitFor(()=>expect(stop).toHaveBeenCalledWith('s',{includeAgents:true}));
   expect(conversationHistoryApi.preview).not.toHaveBeenCalled();
   expect(conversationHistoryApi.apply).not.toHaveBeenCalled();
 });
it('stops the running agents under a paused conversation before resending', async () => {
  const paused={...session,status:'paused' as const};
  const child={...session,id:'child',parentSessionId:'s',status:'running' as const};
  useAgentSessionStore.setState({sessions:[paused],childSessions:{s:[child]}});
  const stop=vi.spyOn(useAgentSessionStore.getState(),'cancelSessionRun').mockResolvedValue();
  render(<SessionHistoryProvider session={paused} messages={[]}><Trigger action="edit"/></SessionHistoryProvider>);
  fireEvent.click(screen.getByRole('button',{name:'Open'}));
  await waitFor(()=>expect(stop).toHaveBeenCalledWith('s',{includeAgents:true}));
  await waitFor(()=>expect(conversationHistoryApi.edit).toHaveBeenCalledWith('s',expect.objectContaining({message:'Edited'})));
});
it('stops the agents again and resends when the runtime refuses the rewind as busy', async () => {
  const running={...session,status:'running' as const};
  const stop=vi.spyOn(useAgentSessionStore.getState(),'cancelSessionRun').mockResolvedValue();
  vi.mocked(conversationHistoryApi.edit)
    .mockRejectedValueOnce(Object.assign(new Error('Stop the session and its agents before restoring history.'),{code:'HISTORY_SESSION_BUSY'}))
    .mockResolvedValueOnce({sessionId:'s',revision:1});
  render(<SessionHistoryProvider session={running} messages={[]}><Trigger action="edit"/></SessionHistoryProvider>);
  fireEvent.click(screen.getByRole('button',{name:'Open'}));
  await waitFor(()=>expect(conversationHistoryApi.edit).toHaveBeenCalledTimes(2));
  expect(stop).toHaveBeenCalledTimes(2);
  expect(vi.mocked(conversationHistoryApi.edit).mock.calls[0][1]).toEqual(
    vi.mocked(conversationHistoryApi.edit).mock.calls[1][1],
  );
});
it('blocks edit/resend for an append-only fork before requesting any history mutation', async () => {
   const forked={...session,sessionMetadata:{...session.sessionMetadata,historyRollbackEnabled:false}};
   render(<SessionHistoryProvider session={forked} messages={[]}><Trigger action="edit"/></SessionHistoryProvider>);
   fireEvent.click(screen.getByRole('button',{name:'Open'}));
   expect(conversationHistoryApi.preview).not.toHaveBeenCalled();
   expect(conversationHistoryApi.edit).not.toHaveBeenCalled();
   expect(screen.getByRole('note')).toHaveTextContent('只追加历史');
});
it('edits a persisted message when there are no checkpoints and checkpoint loading fails', async () => {
  vi.mocked(conversationHistoryApi.list).mockRejectedValue(new Error('Checkpoint service unavailable'));
  render(<SessionHistoryProvider session={session} messages={[]}><UserMessageBlock messageId="msg" content="Original"/></SessionHistoryProvider>);
  const edit = screen.getByRole('button', {name:'编辑消息'});
  expect(edit).not.toHaveAttribute('aria-disabled','true');
  fireEvent.click(edit);
  fireEvent.change(screen.getByRole('textbox'),{target:{value:'Updated'}});
  fireEvent.click(screen.getByRole('button',{name:'发送'}));
  await waitFor(()=>expect(conversationHistoryApi.edit).toHaveBeenCalledWith('s',expect.objectContaining({messageId:'msg',message:'Updated'})));
  expect(conversationHistoryApi.preview).not.toHaveBeenCalled();
  expect(conversationHistoryApi.apply).not.toHaveBeenCalled();
});
it('shows send errors, retains the draft, and retries with the same request identity', async () => {
  vi.mocked(conversationHistoryApi.edit).mockRejectedValueOnce(new Error('Network unavailable'));
  render(<SessionHistoryProvider session={session} messages={[]}><UserMessageBlock messageId="msg" content="Original"/></SessionHistoryProvider>);
  fireEvent.click(screen.getByRole('button',{name:'编辑消息'}));
  fireEvent.change(screen.getByRole('textbox'),{target:{value:'Updated'}});
  fireEvent.click(screen.getByRole('button',{name:'发送'}));
  expect(await screen.findByRole('alert')).toHaveTextContent('Network unavailable');
  expect(screen.getByRole('textbox')).toHaveValue('Updated');
  fireEvent.click(screen.getByRole('button',{name:'发送'}));
  await waitFor(()=>expect(screen.queryByRole('textbox')).not.toBeInTheDocument());
  expect(vi.mocked(conversationHistoryApi.edit).mock.calls[0]).toEqual(vi.mocked(conversationHistoryApi.edit).mock.calls[1]);
});
it('blocks truncated message previews even without checkpoints', () => {
  const messages=[{id:'msg',role:'user',historyProjection:{truncated:true}}] as unknown as AgentRuntimeMessage[];
  render(<SessionHistoryProvider session={session} messages={messages}><UserMessageBlock messageId="msg" content="Preview"/></SessionHistoryProvider>);
  expect(screen.getByRole('button',{name:'编辑消息'})).toHaveAttribute('aria-disabled','true');
});
it('guards duplicate edit submissions before a render occurs', async () => {
  let resolve!: (value: {sessionId:string;revision:number}) => void;
  vi.mocked(conversationHistoryApi.edit).mockImplementationOnce(()=>new Promise(r=>{resolve=r;}));
  function Double(){const h=useSessionHistory();return <button onClick={()=>{void h?.edit('msg','Updated');void h?.edit('msg','Updated');}}>Double edit</button>;}
  render(<SessionHistoryProvider session={session} messages={[]}><Double/></SessionHistoryProvider>);
  fireEvent.click(screen.getByRole('button',{name:'Double edit'}));
  expect(conversationHistoryApi.edit).toHaveBeenCalledOnce();
  await act(async()=>{resolve({sessionId:'s',revision:1});});
});
describe('checkpoint request scheduling',()=>{
  function Boundary({session}: {session: AgentSession}){
    const [messages,setMessages]=useState<{id:string}[]>([]);
    return <SessionHistoryProvider session={session} messages={messages as never}>
      <button onClick={()=>setMessages(m=>[...m,{id:`m${m.length}`}])}>Append message</button>
    </SessionHistoryProvider>;
  }
  it('does not fetch checkpoints while a run is active',async()=>{
    const running={...session,status:'running' as const};
    render(<Boundary session={running}/>);
    fireEvent.click(screen.getByRole('button',{name:'Append message'}));
    fireEvent.click(screen.getByRole('button',{name:'Append message'}));
    await act(async()=>{await Promise.resolve();});
    expect(conversationHistoryApi.list).not.toHaveBeenCalled();
  });
  it('fetches once when the run settles and ignores later message growth',async()=>{
    const {rerender}=render(<Boundary session={{...session,status:'running' as const}}/>);
    rerender(<Boundary session={{...session,status:'completed' as const}}/>);
    await waitFor(()=>expect(conversationHistoryApi.list).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button',{name:'Append message'}));
    await act(async()=>{await Promise.resolve();});
    expect(conversationHistoryApi.list).toHaveBeenCalledTimes(1);
  });
});

describe('unavailable session',()=>{
  const refused=Object.assign(new Error('corrupt history'),{code:'session_unavailable'});
  function Rerenderable(){
    const [tick,setTick]=useState(0);
    return <>
      <button onClick={()=>setTick(t=>t+1)}>Rerender</button>
      <SessionHistoryProvider session={session} messages={[]}><Trigger/>{tick}</SessionHistoryProvider>
    </>;
  }
  it('enters an unavailable state instead of retrying the same broken history',async()=>{
    vi.mocked(conversationHistoryApi.list).mockRejectedValue(refused);
    render(<Rerenderable/>);
    expect(await screen.findByRole('status')).toHaveTextContent('会话不可用');
    expect(screen.getByRole('status')).toHaveAttribute('title','此会话的历史记录无法读取，历史操作已暂停');
    expect(conversationHistoryApi.list).toHaveBeenCalledTimes(1);
    await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Rerender'})));
    expect(conversationHistoryApi.list).toHaveBeenCalledTimes(1);
    await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Open'})));
    expect(conversationHistoryApi.preview).not.toHaveBeenCalled();
    expect(conversationHistoryApi.list).toHaveBeenCalledTimes(1);
  });
  it('disables edit and rollback without issuing another request',async()=>{
    vi.mocked(conversationHistoryApi.list).mockRejectedValue(refused);
    render(<SessionHistoryProvider session={session} messages={[{id:'msg',role:'user',metadata:{}} as AgentRuntimeMessage]}>
      <UserMessageBlock messageId="msg" content="Original requirement"/>
      <Trigger action="edit"/>
      <Trigger action="rollback"/>
    </SessionHistoryProvider>);
    await screen.findByText('会话不可用', { selector: '[role="status"]' });
    expect(screen.getByRole('button',{name:'编辑消息'})).toHaveAttribute('aria-disabled','true');
    for(const open of screen.getAllByRole('button',{name:'Open'}))
      await act(async()=>fireEvent.click(open));
    expect(conversationHistoryApi.edit).not.toHaveBeenCalled();
    expect(conversationHistoryApi.preview).not.toHaveBeenCalled();
    expect(conversationHistoryApi.apply).not.toHaveBeenCalled();
    expect(conversationHistoryApi.list).toHaveBeenCalledTimes(1);
  });
  it('keeps ordinary history errors visible instead of marking the session unavailable',async()=>{
    vi.mocked(conversationHistoryApi.list).mockRejectedValue(new Error('network down'));
    render(<SessionHistoryProvider session={session} messages={[]}><Trigger/></SessionHistoryProvider>);
    await waitFor(()=>expect(conversationHistoryApi.list).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});
});
