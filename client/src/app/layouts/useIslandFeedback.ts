import type { MouseEvent } from 'react';
import { loadMotion, reducedMotion } from '../../shared/design/motion';







export function useIslandFeedback() {
  return (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target instanceof Element
      ? event.target.closest<HTMLElement>('button, [role="radio"], select') : null;
    if (!target || !event.currentTarget.contains(target) || target.matches(':disabled, [aria-disabled="true"]') || reducedMotion()) return;
    void loadMotion().then((motion) => {
      if (!target.isConnected || reducedMotion()) return;
      motion.killTweensOf(target);
      motion.fromTo(target, { y: 1.5, scale: .96 }, {
        y: 0, scale: 1, duration: .28, ease: 'power3.out', overwrite: true,
        clearProps: 'transform',
      });
    }).catch(() => {  });
  };
}
