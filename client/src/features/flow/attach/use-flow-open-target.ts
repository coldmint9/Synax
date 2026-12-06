import { useCallback, useSyncExternalStore } from 'react';
import { useFlowStore } from '../data/flow-store';
import { consumeFlowOpen, usePendingFlowOpen } from './flow-open-target';


const noSnapshot = () => null;







export function useFlowOpenTarget(): void {
  const pending = usePendingFlowOpen();

  
  
  const subscribeOpenTarget = useCallback(() => {
    const target = consumeFlowOpen();
    if (target) useFlowStore.getState().setActiveChannel(target.channelId);
    return () => {};
  }, [pending]);
  useSyncExternalStore(subscribeOpenTarget, noSnapshot, noSnapshot);
}
