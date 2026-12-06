import { describe, expect, it } from "vitest";
import type { FlowMessageAttachment } from "../../data/flow-types";
import { flowAttachmentView, groupFlowAttachments } from "../flow-attachment-groups";

function file(mediaType: string, name = "file"): FlowMessageAttachment {
  return { assetId: `asset_${"a".repeat(32)}`, name, mediaType, size: 1 };
}

describe("flowAttachmentView", () => {
  it.each([
    ["image/png", "shot.png", "thumbnail"],
    ["image/jpeg", "shot.jpg", "thumbnail"],
    ["image/webp", "shot.webp", "thumbnail"],
    ["image/svg+xml", "logo.svg", "chip"],
    ["application/pdf", "doc.pdf", "chip"],
    ["text/plain", "notes.txt", "chip"],
    ["video/mp4", "clip.mp4", "chip"],
    ["", "photo.PNG", "thumbnail"],
    ["", "archive.zip", "chip"],
  ])("draws %s (%s) as a %s", (mediaType, name, expected) => {
    expect(flowAttachmentView(file(mediaType, name))).toBe(expected);
  });
});

describe("groupFlowAttachments", () => {
  it("keeps message order inside each row", () => {
    const groups = groupFlowAttachments([
      file("image/png", "first.png"),
      file("application/pdf", "second.pdf"),
      file("image/jpeg", "third.jpg"),
      file("text/plain", "fourth.txt"),
    ]);

    expect(groups.thumbnails.map((f) => f.name)).toEqual(["first.png", "third.jpg"]);
    expect(groups.chips.map((f) => f.name)).toEqual(["second.pdf", "fourth.txt"]);
    expect(groups.hidden).toBe(0);
  });

  it("counts the files past the per-message budget instead of drawing them", () => {
    const many = Array.from({ length: 12 }, (_, index) => file("image/png", `${index}.png`));

    const groups = groupFlowAttachments(many);

    expect(groups.thumbnails).toHaveLength(10);
    expect(groups.hidden).toBe(2);
  });

  it("takes an empty message as nothing to draw", () => {
    expect(groupFlowAttachments([])).toEqual({ thumbnails: [], chips: [], hidden: 0 });
  });
});
