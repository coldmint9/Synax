import { create } from 'zustand';
import type { RuntimeConnectionState } from '../../adapters/transport/rustRuntimeConnection';






export type SessionStreamState = RuntimeConnectionState | 'idle';

interface Connections {
  
  sessions: Record<string, SessionStreamState>;
  
  stalled: Record<string, boolean>;
  set: (id: string, state: SessionStreamState) => void;
  setStalled: (id: string, stalled: boolean) => void;
  remove: (id: string) => void;
}
export const useRuntimeConnectionStore = create<Connections>((set) => ({
  sessions: {},
  stalled: {},
  set: (id, state) => set(current => {
    
    
    const cleared = (state === 'connected' || state === 'idle') && current.stalled[id] === true;
    if (current.sessions[id] === state && !cleared) return current;
    const sessions = current.sessions[id] === state ? current.sessions : { ...current.sessions, [id]: state };
    if (!cleared) return { sessions, stalled: current.stalled };
    const stalled = { ...current.stalled };
    delete stalled[id];
    return { sessions, stalled };
  }),
  setStalled: (id, stalled) => set(current => {
    if ((current.stalled[id] === true) === stalled) return current;
    const next = { ...current.stalled };
    if (stalled) next[id] = true; else delete next[id];
    return { stalled: next };
  }),
  remove: id => set(current => {
    if (!(id in current.sessions) && !(id in current.stalled)) return current;
    const sessions = { ...current.sessions };
    const stalled = { ...current.stalled };
    delete sessions[id];
    delete stalled[id];
    return { sessions, stalled };
  }),
}));
