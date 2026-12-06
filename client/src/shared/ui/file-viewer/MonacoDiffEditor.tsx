import { useCallback, useState } from "react";
import { listen, observeResize } from "../../core/dom";
import { subscribeFrame } from "../../core/frameTicker";
import { applyMonacoTheme, languageForPath, monaco } from "./monacoRuntime";
import "./fileViewer.css";

export interface MonacoDiffEditorProps {
  path: string;
  original: string;
  modified: string;
  ariaLabel?: string;
  
  contentTopInset?: number;
}


export default function MonacoDiffEditor({
  path,
  original,
  modified,
  ariaLabel,
  contentTopInset,
}: MonacoDiffEditorProps) {
  const [error, setError] = useState("");

  
  
  
  const attachEditor = useCallback(
    (host: HTMLDivElement | null) => {
      if (!host) return undefined;
      let alive = true;
      let diffEditor: monaco.editor.IStandaloneDiffEditor | undefined;
      let originalModel: monaco.editor.ITextModel | undefined;
      let modifiedModel: monaco.editor.ITextModel | undefined;
      let stopFrame: (() => void) | undefined;
      let stopResize: (() => void) | undefined;
      let stopWindowResize: (() => void) | undefined;
      let stopVisibility: (() => void) | undefined;
      let themeObserver: MutationObserver | undefined;

      
      const layout = () => {
        if (!alive || document.visibilityState === "hidden" || stopFrame) return;
        stopFrame = subscribeFrame(() => {
          stopFrame = undefined;
          if (alive) diffEditor?.layout();
        });
      };

      const initialize = async () => {
        let language = "plaintext";
        try {
          language = await languageForPath(path);
        } catch {
        }
        if (!alive) return;

        const identity = crypto.randomUUID();
        originalModel = monaco.editor.createModel(
          original,
          language,
          monaco.Uri.from({
            scheme: "synax-diff-original",
            authority: identity,
            path: `/${path}`,
          }),
        );
        modifiedModel = monaco.editor.createModel(
          modified,
          language,
          monaco.Uri.from({
            scheme: "synax-diff-modified",
            authority: identity,
            path: `/${path}`,
          }),
        );
        diffEditor = monaco.editor.createDiffEditor(host, {
          readOnly: true,
          originalEditable: false,
          automaticLayout: false,
          minimap: { enabled: false },
          wordWrap: "off",
          scrollBeyondLastLine: false,
          smoothScrolling: false,
          renderSideBySide: true,
          renderIndicators: true,
          renderOverviewRuler: true,
          diffAlgorithm: "advanced",
          hideUnchangedRegions: { enabled: false },
          fontFamily: "Liberation Mono, SFMono-Regular, Consolas, monospace",
          fontSize: 13,
          lineHeight: 21,
          padding: { top: contentTopInset ?? 8, bottom: 8 },
          ariaLabel: ariaLabel ?? `查看 ${path} 的 Git diff`,
        });
        diffEditor.setModel({
          original: originalModel,
          modified: modifiedModel,
        });
        const applyTheme = () => {
          applyMonacoTheme(host);
        };
        applyTheme();
        themeObserver = new MutationObserver(applyTheme);
        themeObserver.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ["class", "data-theme", "data-color-scheme", "style"],
        });
        stopResize = observeResize(host, layout);
        stopWindowResize = stopResize
          ? undefined
          : listen(window, "resize", layout);
        stopVisibility = listen(document, "visibilitychange", layout);
        layout();
      };

      void initialize().catch((cause) => {
        if (alive) setError(cause instanceof Error ? cause.message : String(cause));
      });

      return () => {
        alive = false;
        stopFrame?.();
        stopFrame = undefined;
        stopResize?.();
        stopWindowResize?.();
        stopVisibility?.();
        themeObserver?.disconnect();
        diffEditor?.dispose();
        originalModel?.dispose();
        modifiedModel?.dispose();
      };
    },
    [ariaLabel, modified, original, path],
  );

  return (
    <div className="synax-monaco-diff-container">
      {error && <p role="alert">{error}</p>}
      <div ref={attachEditor} className="synax-monaco-diff-editor" />
    </div>
  );
}
