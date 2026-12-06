import { createContext, useContext, type ReactNode } from "react";









const PreviewExpansionContext = createContext<ReadonlySet<string> | null>(null);

export function PreviewExpansionProvider({
  expanded,
  children,
}: {
  expanded: ReadonlySet<string>;
  children: ReactNode;
}) {
  return (
    <PreviewExpansionContext.Provider value={expanded}>
      {children}
    </PreviewExpansionContext.Provider>
  );
}

export function useAutoExpandedPreviewIds(): ReadonlySet<string> | null {
  return useContext(PreviewExpansionContext);
}
