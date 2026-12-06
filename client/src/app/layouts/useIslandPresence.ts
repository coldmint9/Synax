import { useCallback, useRef, useState } from 'react';
import { loadMotion, reducedMotion } from '../../shared/design/motion';







function isDismissed(node: HTMLElement): boolean {
  return node.hasAttribute('inert') || node.getAttribute('aria-hidden') === 'true';
}


export function useIslandPresence<T extends HTMLElement = HTMLDivElement>(open: boolean) {
  const [present, setPresent] = useState(open);
  const entered = useRef(false);
  const teardown = useRef<(() => void) | null>(null);

  
  
  if (open && !present) setPresent(true);

  const ref = useCallback((node: T | null) => {
    teardown.current?.();
    teardown.current = null;
    if (!node) return;
    let disposed = false;
    let epoch = 0;
    let dismissed = isDismissed(node);
    let animationCleanup: (() => void) | undefined;

    const finish = () => {
      if (disposed || !dismissed) return;
      entered.current = false;
      setPresent(false);
    };
    
    const settle = () => {
      animationCleanup?.();
      animationCleanup = undefined;
      node.style.removeProperty('opacity');
      node.style.removeProperty('transform');
      entered.current = !dismissed;
      finish();
    };
    const play = () => {
      const current = ++epoch;
      animationCleanup?.();
      animationCleanup = undefined;
      if (reducedMotion()) { settle(); return; }
      const showing = !dismissed;
      if (showing && !entered.current) node.style.opacity = '0';
      void loadMotion().then((motion) => {
        if (disposed || current !== epoch) return;
        if (reducedMotion()) { settle(); return; }
        if (showing && !entered.current) motion.set(node, { y: -7, opacity: 0 });
        entered.current = true;
        motion.to(node, {
          y: showing ? 0 : -5, opacity: showing ? 1 : 0,
          duration: showing ? .24 : .18, ease: 'power3.out', overwrite: true,
          onComplete: finish,
        });
        animationCleanup = () => motion.killTweensOf(node);
      }).catch(() => {
        if (!disposed && current === epoch) settle();
      });
    };
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onPreference = () => {
      if (!reducedMotion()) return;
      epoch++;
      settle();
    };
    preference.addEventListener('change', onPreference);
    const attributes = new MutationObserver(() => {
      const next = isDismissed(node);
      if (next === dismissed) return;
      dismissed = next;
      play();
    });
    attributes.observe(node, { attributes: true, attributeFilter: ['inert', 'aria-hidden'] });
    play();
    const stop = () => {
      if (disposed) return;
      disposed = true;
      attributes.disconnect();
      preference.removeEventListener('change', onPreference);
      animationCleanup?.();
      animationCleanup = undefined;
    };
    teardown.current = stop;
    return stop;
  }, []);

  return { ref, present };
}
