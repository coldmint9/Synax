import { createContext, useContext, type ReactNode } from "react";

const WorkbenchShellContext = createContext({ integratedSessions: false });

export function WorkbenchShellProvider({
  integratedSessions,
  children,
}: {
  integratedSessions: boolean;
  children: ReactNode;
}) {
  return (
    <WorkbenchShellContext.Provider value={{ integratedSessions }}>
      {children}
    </WorkbenchShellContext.Provider>
  );
}

export function useWorkbenchShell() {
  return useContext(WorkbenchShellContext);
}
