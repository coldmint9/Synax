import type { ReactNode } from "react";
import { Navigate } from "react-router-dom";
import { Spinner } from "@/shared/ui/ui/Display";
import {
  useFlowEntryEnabled,
  useFlowEntryLoaded,
  useFlowEntryRead,
} from "../flow-entry";





export function FlowEntryRoute({ children }: { children: ReactNode }) {
  
  
  useFlowEntryRead();
  const enabled = useFlowEntryEnabled();
  const loaded = useFlowEntryLoaded();

  if (!loaded) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner size="sm" />
      </div>
    );
  }
  if (!enabled) return <Navigate to="/" replace />;
  return <>{children}</>;
}
