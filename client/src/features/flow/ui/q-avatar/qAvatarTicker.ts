



import {
  frameTickerListenerCount,
  subscribeFrame,
} from "../../../../shared/core/frameTicker";

export function subscribeQAvatarTicker(step: (dt: number) => void): () => void {
  return subscribeFrame((_now, dt) => step(dt));
}

export const qAvatarTickerListenerCount = frameTickerListenerCount;
