import { describe, expect, it } from "vitest";
import type { InactiveArchiveCandidate } from "../../../adapters/transport/agentRuntime";
import {
  archiveRangeBounds,
  filterArchiveCandidates,
  isPresetArchiveRange,
  presetArchiveRange,
  toDateKey,
} from "../inactiveSessionArchive";

function candidate(id: string, activityAt: string): InactiveArchiveCandidate {
  return {
    session: { id } as InactiveArchiveCandidate["session"],
    subtreeSize: 1,
    lastActivityAt: activityAt,
  };
}

const titleOf = (item: InactiveArchiveCandidate) => item.session.id;

describe("inactive session archive filtering", () => {
  const now = new Date(2026, 10, 11, 15, 30);
  const candidates = [
    candidate("today", new Date(2026, 10, 11, 9, 0).toISOString()),
    candidate("five-days", new Date(2026, 10, 6, 9, 0).toISOString()),
    candidate("ten-days", new Date(2026, 10, 1, 9, 0).toISOString()),
    candidate("forty-days", new Date(2026, 9, 2, 9, 0).toISOString()),
  ];

  it("turns a quick preset into the end of that local day", () => {
    expect(presetArchiveRange(7, now)).toEqual({ from: "", to: "2026-11-04" });
    expect(isPresetArchiveRange({ from: "", to: "2026-11-04" }, 7, now)).toBe(true);
    expect(isPresetArchiveRange({ from: "2026-10-01", to: "2026-11-04" }, 7, now)).toBe(false);
    expect(toDateKey(now)).toBe("2026-11-11");
  });

  it("keeps everything quiet up to the preset day and drops newer sessions", () => {
    const visible = filterArchiveCandidates(candidates, {
      range: presetArchiveRange(7, now),
      query: "",
      titleOf,
    });
    expect(visible.map((item) => item.session.id)).toEqual(["ten-days", "forty-days"]);
  });

  it("narrows with a custom start date and a title filter", () => {
    const range = { from: "2026-10-05", to: "2026-11-10" };
    expect(
      filterArchiveCandidates(candidates, { range, query: "", titleOf }).map(
        (item) => item.session.id,
      ),
    ).toEqual(["five-days", "ten-days"]);
    expect(
      filterArchiveCandidates(candidates, {
        range: { from: "", to: "" },
        query: "FIVE",
        titleOf,
      }).map((item) => item.session.id),
    ).toEqual(["five-days"]);
  });

  it("sends the range as an inclusive start and an exclusive end", () => {
    const bounds = archiveRangeBounds({ from: "2026-11-01", to: "2026-11-04" });
    expect(bounds.after).toBe(new Date(2026, 10, 1).toISOString());
    expect(bounds.before).toBe(new Date(2026, 10, 5).toISOString());
    expect(archiveRangeBounds({ from: "", to: "" })).toEqual({});
  });
});
