import { useCallback, useMemo, useRef, useSyncExternalStore } from "react";
import { defaultUrlTransform, type Components, type UrlTransform } from "react-markdown";
import { agentRuntimeApi } from "../../adapters/transport/agentRuntime";
import { runtimeMedia } from "../../adapters/transport/runtimeMedia";
import { MarkdownImage } from "../../shared/ui/markdown/MarkdownImage";
import { Skeleton } from "../../shared/ui/ui/Display";
import {
  parseFileLink,
  resolveDocumentRelativePath,
  type FileLinkRoot,
} from "./fileLink";
import {
  loadMarkdownImageSource,
  peekMarkdownImageSource,
  releaseMarkdownImageSource,
  retainMarkdownImageSource,
  type MarkdownImageSource,
} from "./markdownImageSource";

interface Scope {
  sessionId: string | null;
  workspacePath?: string | null;
  roots?: readonly FileLinkRoot[];
  path?: string;
  rootId?: string;
}


const ASSET_SRC = /^asset:([a-z0-9_-]+)$/i;

const ASSET_UUID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;

const EXTERNAL_SRC = /^(?:https?:|data:|blob:|\/\/)/i;







function canonicalAssetId(payload: string): string | undefined {
  const value = payload.trim();
  if (!value) return undefined;
  const uuid = value.startsWith("asset_") ? value.slice(6) : value;
  if (!ASSET_UUID.test(uuid)) return undefined;
  return `asset_${uuid.replace(/-/g, "").toLowerCase()}`;
}


export function runtimeAssetId(src: string): string | undefined {
  const explicit = ASSET_SRC.exec(src);
  if (explicit) return canonicalAssetId(explicit[1]) ?? explicit[1];
  if (EXTERNAL_SRC.test(src)) return undefined;
  
  return canonicalAssetId(src.split(/[\\/]/).pop() ?? "");
}

export function resolveMarkdownImage(src: string, scope: Scope) {
  if (!src || EXTERNAL_SRC.test(src)) return null;
  
  if (runtimeAssetId(src)) return null;
  if (/^(?:file:|\/|[a-z]:[\\/])/i.test(src)) {
    return parseFileLink(src, undefined, scope.workspacePath, scope.roots);
  }
  if (/^[a-z][a-z\d+.-]*:/i.test(src)) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(src.split(/[?#]/)[0]);
  } catch {
    return null;
  }
  const path = resolveDocumentRelativePath(decoded, scope.path);
  return path ? { path, rootId: scope.rootId } : null;
}


interface ImageResolution {
  key: string;
  source?: MarkdownImageSource;
  failed?: boolean;
}

function WorkspaceMarkdownImage({ src = "", alt = "", title, scope }: {
  src?: string;
  alt?: string;
  title?: string;
  scope: Scope;
}) {
  const assetId = runtimeAssetId(src);
  const target = assetId || !scope.sessionId
    ? null
    : resolveMarkdownImage(src, scope);
  const sessionId = scope.sessionId;
  const path = target?.path;
  const rootId = target?.rootId;
  const key = JSON.stringify([sessionId, assetId ?? null, path, rootId]);
  const scoped = Boolean(assetId || target);
  
  
  const resolutionRef = useRef<{ current?: ImageResolution } | null>(null);
  resolutionRef.current ??= {};
  const getResolution = useCallback(
    () => resolutionRef.current!.current,
    [],
  );
  const subscribeSource = useCallback(
    (notify: () => void) => {
      const state = resolutionRef.current!;
      
      
      if (state.current && state.current.key !== key) state.current = undefined;
      let disposed = false;
      const settle = (resolution: ImageResolution) => {
        if (disposed) return;
        state.current = resolution;
        notify();
      };
      
      
      if (scoped) retainMarkdownImageSource(key);
      const cached = peekMarkdownImageSource(key);
      if (sessionId && (path || assetId) && !cached && !state.current?.source) {
        const read = assetId
          ? runtimeMedia.blob(assetId)
          : agentRuntimeApi.getSessionEnvironmentFileMedia(sessionId, path!, rootId);
        void loadMarkdownImageSource(key, () => read)
          .then((resolved) => settle({ key, source: resolved }))
          .catch(() => settle({ key, failed: true }));
      }
      return () => {
        disposed = true;
        if (scoped) releaseMarkdownImageSource(key);
        
        if (state.current?.failed) state.current = undefined;
      };
    },
    [assetId, key, path, rootId, scoped, sessionId],
  );
  const resolution = useSyncExternalStore(subscribeSource, getResolution);
  const settled = resolution?.key === key ? resolution : undefined;
  const source = peekMarkdownImageSource(key) ?? settled?.source;

  if (!target && !assetId) return <MarkdownImage src={defaultUrlTransform(src)} alt={alt} title={title} />;
  if (source)
    return (
      <MarkdownImage
        src={source.url}
        width={source.width}
        height={source.height}
        alt={alt}
        title={title}
      />
    );
  if (settled?.failed)
    return <span className="markdown-image-error" role="status">图片加载失败{alt ? `：${alt}` : ""}</span>;
  
  return <Skeleton className="markdown-image-pending" />;
}

export function useWorkspaceMarkdownImages(scope: Scope): {
  components: Components;
  urlTransform: UrlTransform;
} {
  const { sessionId, workspacePath, roots, path, rootId } = scope;
  return useMemo(() => {
    const imageScope = { sessionId, workspacePath, roots, path, rootId };
    return {
      components: {
        img: ({ src, alt, title }) => <WorkspaceMarkdownImage src={src} alt={alt} title={title} scope={imageScope} />,
      },
      urlTransform: (url, key) => key === "src" && sessionId && (runtimeAssetId(url) || resolveMarkdownImage(url, imageScope))
        ? url : defaultUrlTransform(url),
    };
  }, [sessionId, workspacePath, roots, path, rootId]);
}
