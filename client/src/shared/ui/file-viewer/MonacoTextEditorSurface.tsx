import { useCallback, useRef, useState } from "react";
import { listen, observeResize } from "../../core/dom";
import { subscribeFrame } from "../../core/frameTicker";
import { applyMonacoTheme, monaco, languageForPath } from "./monacoRuntime";
import type { MonacoTextEditorProps } from "./MonacoTextEditor";

interface TextSurfaceInstance {
  update(): void;
}

export default function MonacoTextEditorSurface(props: MonacoTextEditorProps) {
  const latest = useRef(props);
  latest.current = props;
  const instance = useRef<TextSurfaceInstance | null>(null);
  const [error, setError] = useState("");

  
  
  const attachEditor = useCallback((host: HTMLDivElement | null) => {
    if (!host) return undefined;
    let alive = true,
      updating = false,
      changed = false;
    let model: monaco.editor.ITextModel | undefined,
      editor: monaco.editor.IStandaloneCodeEditor | undefined;
    let lastSent = latest.current.content;
    let stopFrame: (() => void) | undefined;
    let theme: MutationObserver | undefined;
    const disposables: monaco.IDisposable[] = [];
    const flush = () => {
      if (!model || !changed || !latest.current.onChange) return;
      changed = false;
      lastSent = model.getValue();
      latest.current.onChange(lastSent);
    };
    
    const layout = () => {
      if (!alive || document.visibilityState === "hidden" || stopFrame) return;
      stopFrame = subscribeFrame(() => {
        stopFrame = undefined;
        if (alive) editor?.layout();
      });
    };
    const visibility = () => {
      if (document.visibilityState === "hidden") {
        flush();
        stopFrame?.();
        stopFrame = undefined;
      } else layout();
    };
    const update = () => {
      if (!editor || !model) return;
      editor.updateOptions({ readOnly: !latest.current.onChange });
      
      if (latest.current.content === lastSent) return;
      if (changed) {
        flush();
        return;
      }
      lastSent = latest.current.content;
      if (model.getValue() === lastSent) return;
      const view = editor.saveViewState();
      updating = true;
      try {
        model.setValue(lastSent);
      } finally {
        updating = false;
      }
      if (view) editor.restoreViewState(view);
    };
    
    
    const state: TextSurfaceInstance = { update };
    instance.current = state;
    latest.current.registerFlush?.(flush);
    const initialize = async () => {
      let language = "plaintext";
      if (
        !latest.current.plainText &&
        latest.current.content.length <= 4 * 1024 * 1024
      ) {
        try {
          language = await languageForPath(latest.current.path);
        } catch {
        }
      }
      if (!alive) return;
      lastSent = latest.current.content;
      model = monaco.editor.createModel(
        lastSent,
        language,
        monaco.Uri.from({
          scheme: "synax-text",
          authority: crypto.randomUUID(),
          path: `/${latest.current.path}`,
        }),
      );
      editor = monaco.editor.create(host, {
        model,
        readOnly: !latest.current.onChange,
        automaticLayout: false,
        minimap: { enabled: false },
        wordWrap: "off",
        scrollBeyondLastLine: false,
        padding: { top: latest.current.contentTopInset ?? 0, bottom: 8 },
        smoothScrolling: false,
        largeFileOptimizations: true,
        maxTokenizationLineLength: 20_000,
        folding: lastSent.length <= 4 * 1024 * 1024,
        fontFamily: "Liberation Mono, SFMono-Regular, Consolas, monospace",
        fontSize: 13,
        lineHeight: 21,
        ariaLabel:
          latest.current.ariaLabel ||
          `${latest.current.onChange ? "编辑文件" : "查看文件"} ${latest.current.path}`,
      });
      disposables.push(
        model.onDidChangeContent(() => {
          if (updating || !latest.current.onChange) return;
          if (!changed) latest.current.onDirty?.();
          
          
          changed = true;
        }),
      );
      disposables.push(editor.onDidBlurEditorWidget(flush));
      disposables.push(
        editor.addAction({
          id: "synax-save-file",
          label: "保存文件",
          keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
          run: () => {
            flush();
            latest.current.onSave?.();
          },
        }),
      );
      const applyTheme = () => {
        applyMonacoTheme(host);
      };
      applyTheme();
      theme = new MutationObserver(applyTheme);
      theme.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["class", "data-theme", "data-color-scheme", "style"],
      });
      const stopResize = observeResize(host, layout);
      const stopWindowResize = stopResize
        ? undefined
        : listen(window, "resize", layout);
      const stopVisibility = listen(document, "visibilitychange", visibility);
      disposables.push(
        { dispose: () => stopResize?.() },
        { dispose: () => stopWindowResize?.() },
        { dispose: () => stopVisibility?.() },
      );
      layout();
    };
    void initialize().catch((cause) => {
      if (alive)
        setError(cause instanceof Error ? cause.message : String(cause));
    });
    return () => {
      flush();
      alive = false;
      if (instance.current === state) instance.current = null;
      latest.current.registerFlush?.(null);
      stopFrame?.();
      stopFrame = undefined;
      theme?.disconnect();
      for (const disposable of disposables) disposable.dispose();
      editor?.dispose();
      model?.dispose();
    };
  }, []);

  
  
  
  const attachContentSync = useCallback(
    (node: HTMLDivElement | null) => {
      if (node) instance.current?.update();
    },
    [props.content, props.onChange],
  );

  return (
    <div ref={attachContentSync} className="synax-monaco-text-container">
      {error && <p role="alert">{error}</p>}
      <div ref={attachEditor} className="synax-monaco-text-editor" />
    </div>
  );
}
