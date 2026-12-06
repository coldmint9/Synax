import { useCallback, useSyncExternalStore } from 'react';
import { listen } from '../../shared/core/dom';
import { conversationHistoryApi } from '../../adapters/transport/conversationHistory';
import { useAgentSessionStore } from './state/agentSessionStore';
const sent=new Map<string,number>();

const noSnapshot=()=>null;





export function useConversationHistoryVisit(sessionId?:string):void {
  const subscribe=useCallback(()=> {
    if(!sessionId)return ()=>{};
    const visit=()=> {
      if(document.visibilityState==='hidden'||!document.hasFocus()||useAgentSessionStore.getState().selectedSessionId!==sessionId)return;
      const now=Date.now();if(now-(sent.get(sessionId)??0)<30_000)return;
      sent.set(sessionId,now);
      void conversationHistoryApi.visit(sessionId).catch(()=>{if(sent.get(sessionId)===now)sent.delete(sessionId);});
    };
    const onVisibility=()=>{if(document.visibilityState==='visible')visit();};
    visit();
    const stops=[
      listen(window,'focus',visit),
      listen(document,'visibilitychange',onVisibility),
      listen(document,'pointerdown',visit,{passive:true}),
      listen(document,'keydown',visit),
    ];
    return ()=> {for(const stop of stops)stop?.();};
  },[sessionId]);
  useSyncExternalStore(subscribe,noSnapshot,noSnapshot);
}
