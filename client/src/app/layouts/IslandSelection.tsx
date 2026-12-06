import { useCallback, useRef, type ReactNode } from 'react';
import type { gsap } from 'gsap';
import { loadMotion, reducedMotion } from '../../shared/design/motion';

type Geometry = { x: number; y: number; width: number; height: number };







interface SelectionSession {
  geometry: Map<string, Geometry>;
  options: Set<HTMLElement>;
  engine: typeof gsap | null;
  loading: boolean;
  unavailable: boolean;
  positioned: boolean;
  previous: string;
  baseWidth: number;
  baseHeight: number;
  
  apply: (() => void) | null;
}

function createSelectionSession(): SelectionSession {
  return {
    geometry: new Map(),
    options: new Set(),
    engine: null,
    loading: false,
    unavailable: false,
    positioned: false,
    previous: '',
    baseWidth: 0,
    baseHeight: 0,
    apply: null,
  };
}


export function IslandSelection({ activeKey, children, className = '' }: {
  activeKey: string | null;
  children: ReactNode;
  className?: string;
}) {
  const sessionRef = useRef<SelectionSession | null>(null);
  if (sessionRef.current === null) sessionRef.current = createSelectionSession();
  const session = sessionRef.current;

  
  
  const attach = useCallback((group: HTMLDivElement | null) => {
    if (!group) return;
    const host = group;
    const indicator = host.querySelector<HTMLElement>('[data-island-indicator]');
    if (!indicator) return;
    let disposed = false;

    
    const loadEngine = () => {
      if (session.engine || session.loading || session.unavailable) return;
      session.loading = true;
      void loadMotion().then((motion) => {
        session.loading = false;
        session.engine = motion;
        session.apply?.();
      }).catch(() => {
        session.loading = false;
        session.unavailable = true;
        session.apply?.();
      });
    };

    const apply = () => {
      if (disposed) return;
      const target = activeKey === null ? undefined : session.geometry.get(activeKey);
      const reduce = reducedMotion();
      const signature = `${reduce}:${target ? `${target.x}:${target.y}:${target.width}:${target.height}` : 'hidden'}`;
      if (signature === session.previous) return;
      if (!session.engine && !reduce && !session.unavailable && target) {
        
        loadEngine();
        return;
      }
      session.previous = signature;
      if (!target) {
        if (session.engine && !reduce) session.engine.to(indicator, { opacity: 0, duration: .16, overwrite: true });
        else if (session.engine) { session.engine.killTweensOf(indicator); session.engine.set(indicator, { opacity: 0 }); }
        else indicator.style.opacity = '0';
        session.positioned = false;
        return;
      }
      if (reduce || !session.engine || !session.positioned) {
        const values = { ...target, opacity: 1, scaleX: 1, scaleY: 1, transformOrigin: '0 0' };
        if (session.engine) { session.engine.killTweensOf(indicator); session.engine.set(indicator, values); }
        else Object.assign(indicator.style, {
          transform: `translate(${target.x}px, ${target.y}px)`,
          width: `${target.width}px`, height: `${target.height}px`, opacity: '1',
        });
      } else {
        
        if (session.baseWidth !== target.width || session.baseHeight !== target.height) {
          const width = session.baseWidth * Number(session.engine.getProperty(indicator, 'scaleX'));
          const height = session.baseHeight * Number(session.engine.getProperty(indicator, 'scaleY'));
          session.engine.set(indicator, {
            width: target.width, height: target.height,
            scaleX: width / target.width, scaleY: height / target.height,
          });
        }
        session.engine.to(indicator, { x: target.x, y: target.y, scaleX: 1, scaleY: 1, opacity: 1, duration: .28, ease: 'power3.out', overwrite: true });
      }
      session.baseWidth = target.width;
      session.baseHeight = target.height;
      session.positioned = true;
    };

    const measure = () => {
      if (disposed) return;
      
      session.geometry.clear();
      for (const option of session.options) {
        const width = option.offsetWidth;
        const height = option.offsetHeight;
        if (width && height) session.geometry.set(option.dataset.islandOption!, { x: option.offsetLeft, y: option.offsetTop, width, height });
      }
      apply();
    };
    const resize = new ResizeObserver(measure);
    resize.observe(host);
    const observeOptions = () => {
      if (disposed) return;
      const next = new Set(host.querySelectorAll<HTMLElement>('[data-island-option]'));
      for (const option of session.options) if (!next.has(option)) { resize.unobserve(option); session.options.delete(option); }
      for (const option of next) { session.options.add(option); resize.observe(option); }
    };
    observeOptions();
    
    const childrenObserver = new MutationObserver(observeOptions);
    childrenObserver.observe(host, { childList: true, subtree: true });
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    preference.addEventListener('change', apply);
    session.apply = apply;
    apply();
    return () => {
      disposed = true;
      if (session.apply === apply) session.apply = null;
      resize.disconnect();
      childrenObserver.disconnect();
      preference.removeEventListener('change', apply);
      session.engine?.killTweensOf(indicator);
    };
  }, [activeKey, session]);

  return <div ref={attach} className={`island-selection ${className}`}>
    <span className="island-selection-pill" data-island-indicator="" aria-hidden="true" />
    {children}
  </div>;
}
