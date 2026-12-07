import {afterAll} from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {startRustRuntimeSidecar} from '../local-node/infrastructure/runtime/rust-sidecar.js';
import {businessStore,BUSINESS_COLLECTIONS} from '../local-node/infrastructure/persistence/business-store.js';
import {runtimeClient,decode} from '../local-node/modules/agent-runtime/sidecar/runtime-repository.js';
import {randomUUID} from 'node:crypto';
type RuntimeHandle = Awaited<ReturnType<typeof startRustRuntimeSidecar>>;
let supervisor:RuntimeHandle|undefined;
let temporaryRoot:string|undefined;
let dataRoot:string|undefined;
let historyEngine:'v3'|undefined;
let priorHistoryEngine:string|undefined;
let starting:Promise<void>|undefined;


export function selectV3TestHistory():void {
  if (historyEngine === 'v3') return;
  if (starting) throw new Error('Select the test history engine before starting the runtime.');
  historyEngine = 'v3';
  priorHistoryEngine = process.env.SYNAX_HISTORY_ENGINE;
  process.env.SYNAX_HISTORY_ENGINE = 'v3';
}

export function ensureTestRuntime():Promise<void> {
  return starting ??= (async()=>{
    process.env.SYNAX_RUNTIME_TEST_MODE = '1';
    temporaryRoot=await fs.mkdtemp(path.join(os.tmpdir(),'synax-rust-test-'));
    
    dataRoot=historyEngine === 'v3' ? path.join(temporaryRoot,'v3') : temporaryRoot;
    process.env.DATA_ROOT = dataRoot;
    
    
    supervisor=await startRustRuntimeSidecar(undefined, historyEngine === 'v3' ? {dataRoot} : undefined);
    if (process.env.SYNAX_RUNTIME_SIDECAR_STREAM !== 'disabled')
      process.env.SYNAX_RUNTIME_SIDECAR_STREAM='authoritative';
    await businessStore.refresh();
  })();
}
async function replaceTestRuntime(resetData = false):Promise<void> {
  await ensureTestRuntime();
  if (!supervisor || !dataRoot) throw new Error('Test runtime is unavailable.');
  await supervisor.stop();
  if (resetData) await fs.rm(dataRoot, {recursive:true,force:true});
  process.env.DATA_ROOT = dataRoot;
  supervisor = await startRustRuntimeSidecar(undefined, historyEngine === 'v3' ? {dataRoot} : undefined);
}

export function restartTestRuntime():Promise<void> {
  return replaceTestRuntime();
}
export async function clearBusinessTestData():Promise<void> {
  await ensureTestRuntime();await businessStore.flush();
  if (historyEngine === 'v3') {
    
    
    await replaceTestRuntime(true);
    await businessStore.refresh();
    return;
  }
  await runtimeClient().resetTestRuntime();
  for(const name of BUSINESS_COLLECTIONS){
    const sessionId=`metadata:${name}`;
    let after:string|undefined;
    do {
      const page=decode<{items:Array<{key:string;revision:number;value:unknown}>;after?:string}>(await runtimeClient().historyCommandGlobal({sessionId,requestId:randomUUID(),operation:'metadata_page',payload:{after,limit:128}}));
      const writes=page.items.filter(r=>r.value!==null).map(r=>({...r,value:null}));
      if(writes.length)await runtimeClient().historyCommandGlobal({sessionId,requestId:randomUUID(),operation:'metadata_commit',payload:{writes}});
      after=page.after;
    }while(after);
  }
  await businessStore.refresh();
}
export async function stopTestRuntime(): Promise<void> {
  await starting?.catch(() => {});
  try {
    if (supervisor) {
      await businessStore.flush().catch(()=>{});
      await supervisor.stop();
    }
  } finally {
    if (historyEngine === 'v3') {
      if (priorHistoryEngine === undefined) delete process.env.SYNAX_HISTORY_ENGINE;
      else process.env.SYNAX_HISTORY_ENGINE = priorHistoryEngine;
    }
    if(temporaryRoot)await fs.rm(temporaryRoot,{recursive:true,force:true});
    supervisor = undefined;
    temporaryRoot = undefined;
    dataRoot = undefined;
    starting = undefined;
  }
}

afterAll(stopTestRuntime);
