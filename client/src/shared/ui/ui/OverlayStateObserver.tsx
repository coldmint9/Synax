import { useCallback, useRef } from "react";










export function OverlayStateObserver({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const listener = useRef(onOpenChange);
  const reported = useRef<boolean | undefined>(undefined);
  const report = useCallback((next: boolean) => {
    if (reported.current === next) return;
    reported.current = next;
    listener.current?.(next);
  }, []);
  const unmountProbe = useCallback(() => () => report(false), [report]);
  return (
    <>
      <span hidden ref={unmountProbe} />
      <span
        hidden
        ref={(node) => {
          listener.current = onOpenChange;
          
          if (node) report(open);
        }}
      />
    </>
  );
}
