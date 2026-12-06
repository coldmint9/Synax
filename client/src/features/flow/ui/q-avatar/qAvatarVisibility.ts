



type Listener = (visible: boolean) => void;

const listeners = new Map<Element, Listener>();
let observer: IntersectionObserver | null = null;

function ensureObserver(): IntersectionObserver | null {
  if (typeof IntersectionObserver === "undefined") return null;
  if (!observer) {
    observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          listeners.get(entry.target)?.(entry.isIntersecting && entry.intersectionRatio > 0);
        }
      },
      { root: null, threshold: 0.01, rootMargin: "48px 0px" },
    );
  }
  return observer;
}


export function subscribeQAvatarVisibility(element: Element, onChange: Listener): () => void {
  const io = ensureObserver();
  if (!io) {
    onChange(true);
    return () => {};
  }
  listeners.set(element, onChange);
  io.observe(element);
  return () => {
    listeners.delete(element);
    io.unobserve(element);
    if (listeners.size === 0) {
      io.disconnect();
      observer = null;
    }
  };
}
