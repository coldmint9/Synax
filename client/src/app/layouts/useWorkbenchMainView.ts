import { useCallback } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  readWorkbenchMainView,
  workbenchViewSearch,
  type WorkbenchMainView,
} from "../../features/agent-workspace/workbenchMainView";

export function useWorkbenchMainView(): {
  view: WorkbenchMainView;
  setView: (view: WorkbenchMainView) => void;
} {
  const location = useLocation();
  const navigate = useNavigate();
  const view = readWorkbenchMainView(location.search);
  const setView = useCallback(
    (next: WorkbenchMainView) => {
      const search = workbenchViewSearch(location.search, next);
      if (search === (location.search || "")) return;
      navigate({ pathname: location.pathname, search }, { replace: true });
    },
    [location.pathname, location.search, navigate],
  );
  return { view, setView };
}
