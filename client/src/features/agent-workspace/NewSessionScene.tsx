import { useCallback, type ReactNode } from "react";
import { loadMotion, reducedMotion } from "../../shared/design/motion";
import { HomeGreeting } from "../home/HomeGreeting";
import "./newSessionWelcome.css";


export function NewSessionScene({ children, home = false }: { children: ReactNode; home?: boolean }) {
  
  
  const bindScene = useCallback((scene: HTMLDivElement | null) => {
    if (!scene || reducedMotion()) return;
    let active = true;
    let cleanup = () => {};
    void loadMotion()
      .then((gsap) => {
        if (!active || reducedMotion()) return;
        const media = window.matchMedia("(prefers-reduced-motion: reduce)");
        const context = gsap.context(() => {
          if (!home && scene.querySelector(".synax-wordmark")) gsap.fromTo(
            ".synax-wordmark",
            { opacity: 0, y: 6 },
            {
              opacity: 1,
              y: 0,
              duration: 0.5,
              ease: "power3.out",
              clearProps: "transform,opacity",
            },
          );
          gsap.fromTo(
            "[data-welcome-enter]",
            { opacity: 0, y: 12 },
            {
              opacity: 1,
              y: 0,
              delay: 0.12,
              duration: 0.6,
              ease: "power3.out",
              clearProps: "transform,opacity",
            },
          );
        }, scene);
        const preference = () => {
          if (media.matches) context.revert();
        };
        media.addEventListener("change", preference);
        cleanup = () => {
          media.removeEventListener("change", preference);
          context.revert();
        };
      })
      .catch(() => {
      });
    return () => {
      active = false;
      cleanup();
    };
  }, [home]);

  return (
    <div
      ref={bindScene}
      className={`session-welcome-layout flex w-full max-w-3xl flex-col items-center gap-6${home ? " session-welcome-layout--home" : ""}`}
    >
      {home && <header className="home-scene-header"><HomeGreeting /></header>}
      {children}
    </div>
  );
}
