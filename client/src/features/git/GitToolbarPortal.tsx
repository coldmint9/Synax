import {
  createContext,
  useContext,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

const GitToolbarContext = createContext<{
  target: HTMLDivElement | null;
  setTarget: (target: HTMLDivElement | null) => void;
  actions: HTMLDivElement | null;
  setActions: (target: HTMLDivElement | null) => void;
}>({
  target: null,
  setTarget: () => {},
  actions: null,
  setActions: () => {},
});


export function GitToolbarProvider({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const [actions, setActions] = useState<HTMLDivElement | null>(null);
  return (
    <GitToolbarContext.Provider value={{ target, setTarget, actions, setActions }}>
      {children}
    </GitToolbarContext.Provider>
  );
}

export function GitToolbarTarget() {
  const { setTarget, setActions } = useContext(GitToolbarContext);
  return (
    <div className="git-island-toolbar git-titlebar">
      <div ref={setTarget} className="git-titlebar__primary" />
      <div ref={setActions} className="git-titlebar__actions" />
    </div>
  );
}

export function GitToolbarContent({ children }: { children: ReactNode }) {
  const { target } = useContext(GitToolbarContext);
  return target ? createPortal(children, target) : null;
}


export function GitToolbarActions({ children }: { children: ReactNode }) {
  const { actions } = useContext(GitToolbarContext);
  return actions ? createPortal(children, actions) : null;
}
