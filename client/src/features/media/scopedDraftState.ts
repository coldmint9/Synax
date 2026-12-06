import { useCallback, useMemo, type SetStateAction } from "react";
import { create } from "zustand";






export function createScopedDraftState<T>() {
  const store = create<{ values: Record<string, T> }>(() => ({ values: {} }));
  function useDraft(scope: string, initialize: () => T) {
    
    const initial = useMemo(initialize, [scope]);
    const select = useCallback(
      (values: Record<string, T>) => (scope in values ? values[scope] : initial),
      [scope, initial],
    );
    const value = store((state) => select(state.values));
    const read = useCallback(
      () => select(store.getState().values),
      [select],
    );
    const set = useCallback(
      (next: SetStateAction<T>) => {
        store.setState((state) => ({
          values: {
            ...state.values,
            [scope]:
              typeof next === "function"
                ? (next as (previous: T) => T)(select(state.values))
                : next,
          },
        }));
      },
      [scope, select],
    );
    return [value, set, read] as const;
  }
  
  function update(scope: string, patch: (previous: T | undefined) => T) {
    store.setState((state) => ({
      values: {
        ...state.values,
        [scope]: patch(state.values[scope]),
      },
    }));
  }
  function read(scope: string): T | undefined {
    return store.getState().values[scope];
  }
  return { useDraft, update, read, reset: () => store.setState({ values: {} }) };
}
