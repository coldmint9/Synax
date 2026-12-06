import { useCallback, useState, type ReactNode } from "react";
import {
  sessionEntryDomId,
  type ConversationTimelineEntry,
} from "./buildConversationTimeline";


export const TRANSCRIPT_ENTRY_READY_EVENT = "transcript-entry-ready";


const INLINE_IMAGE_HEIGHT = 200;

const MEDIA_IMAGE_RESERVE = 138;

const FILE_MEDIA_RESERVE = 44;
const MARKDOWN_IMAGE = /!\[[^\]]*\]\([^)]*\)/g;

function inlineImageCount(content: string): number {
  return content.match(MARKDOWN_IMAGE)?.length ?? 0;
}









export function estimateEntryHeight(entry: ConversationTimelineEntry): number {
  if (entry.kind === "error")
    return 96 + Math.min(240, Math.ceil(entry.message.length / 90) * 18);
  if (entry.kind === "model_switch") return 28;
  if (entry.kind === "interaction")
    return entry.interaction.status === "pending" ? 320 : 100;
  if (entry.kind === "user") {
    const media = (entry.contentParts ?? []).filter(
      (part) => part.type !== "text",
    );
    const imageMedia = media.filter((part) => part.type === "image").length;
    const fileMedia = media.length - imageMedia;
    return (
      Math.min(600, 72 + Math.ceil(entry.content.length / 80) * 20) +
      inlineImageCount(entry.content) * INLINE_IMAGE_HEIGHT +
      imageMedia * MEDIA_IMAGE_RESERVE +
      fileMedia * FILE_MEDIA_RESERVE
    );
  }

  if (entry.kind === "compaction") return 36;
  if (entry.kind === "closeout")
    return entry.closeout.interactive || entry.closeout.report.decision ? 200 : 36;
  if (entry.kind === "work_log") return 28;
  if (entry.kind === "delegations")
    return 8 + entry.blocks.length * 116;

  let height = 28;
  for (const block of entry.turn.blocks) {
    switch (block.type) {
      case "git_merge":
        height += block.superseded ? 76 : 480;
        break;
      case "media":
        height += 180;
        break;
      case "visualization":
        height += 320;
        break;
      case "thinking":
        height += 20;
        break;
      case "text":
        height +=
          Math.min(720, 40 + Math.ceil(block.content.length / 80) * 20) +
          inlineImageCount(block.content) * INLINE_IMAGE_HEIGHT;
        break;
      case "tool_call":
        height += 46;
        break;
      case "tool_call_group":
        height += 46 + Math.max(0, block.calls.length - 1) * 34;
        break;
      case "sub_session":
      case "sub_session_pending":
        height += 76;
        break;
      case "context_compacted":
        height += 40;
        break;
    }
  }
  return height;
}

interface Props {
  entryId: string;
  
  appended?: boolean;
  children: ReactNode;
}
















export function TimelineLazyEntry({ entryId, appended = false, children }: Props) {
  
  const [revealOnAppend] = useState(appended);

  
  
  
  
  const attachEntry = useCallback((element: HTMLDivElement | null) => {
    if (!element || element.dataset.sessionEntry !== entryId) return;
    const schedule =
      typeof requestAnimationFrame === "function"
        ? requestAnimationFrame
        : (callback: FrameRequestCallback) =>
            window.setTimeout(() => callback(performance.now()), 16);
    const cancel =
      typeof cancelAnimationFrame === "function"
        ? cancelAnimationFrame
        : (handle: number) => window.clearTimeout(handle);
    let inner = 0;
    const outer = schedule(() => {
      inner = schedule(() => {
        element.dispatchEvent(
          new CustomEvent(TRANSCRIPT_ENTRY_READY_EVENT, { bubbles: true }),
        );
      });
    });
    return () => {
      cancel(outer);
      cancel(inner);
    };
  }, [entryId]);

  return (
    <div
      ref={attachEntry}
      id={sessionEntryDomId(entryId)}
      data-session-entry={entryId}
      className={
        revealOnAppend ? "session-entry-appended scroll-mt-4" : "scroll-mt-4"
      }
    >
      {children}
    </div>
  );
}
