









import { FLOW_MESSAGE_MAX_ATTACHMENTS } from "../../../../../packages/contracts/flow";
import { getMediaAttachmentKind } from "../../media/mediaAttachmentKind";
import type { FlowMessageAttachment } from "../data/flow-types";


export type FlowAttachmentView = "thumbnail" | "chip";

export function flowAttachmentView(file: FlowMessageAttachment): FlowAttachmentView {
  return getMediaAttachmentKind(file.mediaType, file.name) === "image" ? "thumbnail" : "chip";
}

export interface FlowAttachmentGroups {
  thumbnails: FlowMessageAttachment[];
  chips: FlowMessageAttachment[];
  
  hidden: number;
}









export function groupFlowAttachments(
  attachments: readonly FlowMessageAttachment[],
  limit: number = FLOW_MESSAGE_MAX_ATTACHMENTS,
): FlowAttachmentGroups {
  const groups: FlowAttachmentGroups = { thumbnails: [], chips: [], hidden: 0 };
  const visible = Math.max(0, limit);
  attachments.slice(0, visible).forEach((file) => {
    if (flowAttachmentView(file) === "thumbnail") groups.thumbnails.push(file);
    else groups.chips.push(file);
  });
  groups.hidden = Math.max(0, attachments.length - visible);
  return groups;
}
