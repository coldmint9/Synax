import { useCallback, useState, type RefObject } from "react";
import { ArrowDown } from "@/shared/ui/icons";
import { listen, observeResize } from "../../shared/core/dom";
import { useLocale } from "../../shared/hooks/useLocale";


const BOTTOM_RATIO = 0.1;





const MIN_AWAY_PX = 24;

export function isAwayFromBottom(
  scrollTop: number,
  clientHeight: number,
  scrollHeight: number,
): boolean {
  const range = scrollHeight - clientHeight;
  if (range <= 0) return false;
  return range - scrollTop > Math.max(MIN_AWAY_PX, range * BOTTOM_RATIO);
}








export function ScrollToBottomButton({
  scrollRef,
  onScrollToBottom,
  className,
  bottomOffset,
}: {
  scrollRef: RefObject<HTMLDivElement | null>;
  onScrollToBottom: () => void;
  
  className?: string;
  
  bottomOffset?: string;
}) {
  const { locale } = useLocale();
  const [visible, setVisible] = useState(false);

  
  
  const bindVerdict = useCallback((node: HTMLButtonElement | null) => {
    if (!node) return;
    const element = scrollRef.current;
    if (!element) return;
    const update = () => {
      const next = isAwayFromBottom(
        element.scrollTop,
        element.clientHeight,
        element.scrollHeight,
      );
      setVisible((current) => (next === current ? current : next));
    };
    update();
    
    const content = element.firstElementChild;
    const stopScroll = listen(element, "scroll", update, { passive: true });
    const stopPortResize = observeResize(element, update);
    const stopContentResize = observeResize(content, update);
    return () => {
      stopScroll?.();
      stopPortResize?.();
      stopContentResize?.();
    };
  }, [scrollRef]);

  const label = locale === "zh" ? "滚动到底部" : "Scroll to bottom";

  return (
    <button
      ref={bindVerdict}
      type="button"
      className={
        className ? `session-scroll-to-bottom ${className}` : "session-scroll-to-bottom"
      }
      data-visible={visible ? "true" : "false"}
      style={{ bottom: bottomOffset ?? "1rem" }}
      
      aria-hidden={visible ? undefined : "true"}
      tabIndex={visible ? 0 : -1}
      aria-label={label}
      title={label}
      onClick={onScrollToBottom}
    >
      <ArrowDown size={16} strokeWidth={2} aria-hidden />
    </button>
  );
}
