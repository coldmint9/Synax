import { useCallback, useRef, useState, useSyncExternalStore } from "react";
import { agentRuntimeApi, type AgentRuntimeMessage } from "../../adapters/transport/agentRuntime";
import {
  InlineVisualization,
  VisualizationPlaceholder,
} from "../visualizations/InlineVisualization";
import { VisualizationLoading } from "../visualizations/VisualizationLoading";
import { Button } from "../../shared/ui/ui/Button";
import { StreamingTextBlock } from "./StreamingTextBlock";
import { hideVisualizationSource, visualizationReplyParts } from "./visualizationTranscript";


const noSnapshot = () => null;
const noopRelease = () => {};


function snapshotTitle(message: AgentRuntimeMessage): string {
  const value = (message.metadata as { visualization?: unknown }).visualization;
  const title =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as { title?: unknown }).title
      : undefined;
  return typeof title === "string" && title.trim() ? title : "交互预览";
}



export default function HistoricalVisualizationReply({
  message,
  previewId,
  defaultCollapsed = false,
}: {
  message: AgentRuntimeMessage;
  
  previewId?: string;
  
  defaultCollapsed?: boolean;
}) {
  const [result, setResult] = useState<{ message: AgentRuntimeMessage | null }>();
  const [failed, setFailed] = useState(false);
  const [overridden, setOverridden] = useState(false);
  
  
  const opened = overridden || !defaultCollapsed;

  




  const requestRef = useRef(0);
  const load = useCallback(() => {
    const requestId = (requestRef.current += 1);
    setResult(undefined);
    setFailed(false);
    agentRuntimeApi.messageVisualization(message.sessionId, message.id).then(
      (value) => {
        if (requestRef.current === requestId) setResult(value);
      },
      () => {
        if (requestRef.current === requestId) setFailed(true);
      },
    );
  }, [message.sessionId, message.id]);

  const subscribeLoad = useCallback(() => {
    if (!opened) return noopRelease;
    load();
    return () => {
      requestRef.current += 1;
    };
  }, [load, opened]);
  useSyncExternalStore(subscribeLoad, noSnapshot, noSnapshot);

  if (!opened) return <VisualizationPlaceholder
    id={previewId}
    title={snapshotTitle(message)}
    onExpand={() => setOverridden(true)}
  />;
  if (failed) return <div data-error-toast="off" role="alert">
    预览加载失败。
    <Button size="sm" onClick={() => load()}>重试</Button>
  </div>;
  if (!result) return <VisualizationLoading />;
  
  if (!result.message) return <>
    <StreamingTextBlock
      text={hideVisualizationSource(message.content)} isStreaming={false} markdown />
    <div className="inline-visualization__error" data-error-toast="off" role="alert">
      <strong>预览快照不可用</strong>
      <span>文件可能已移动、删除，或不在当前会话工作区内。请让助手重新生成这个预览。</span>
      <div>
        <Button size="sm" variant="ghost" onClick={() => load()}>
          重试加载
        </Button>
      </div>
    </div>
  </>;
  return <>{visualizationReplyParts({ ...result.message, historyProjection: undefined }, { loadMissing: false }).map((part, index) =>
    part.type === "visualization"
      ? <InlineVisualization key={part.reference.id} visualization={part.reference} />
      : <StreamingTextBlock key={`text:${index}`} text={part.content} isStreaming={false} markdown />,
  )}</>;
}
