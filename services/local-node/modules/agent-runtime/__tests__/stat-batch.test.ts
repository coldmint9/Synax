import { describe, expect, it } from "vitest";
import { statMany } from "../tools/stat-batch.js";

const fakeStat = () => ({ size: 1, mtimeMs: 1 }) as never;

describe("statMany", () => {
  it("stats each distinct path once, however often it repeats", async () => {
    const calls: string[] = [];
    const repeated = Array.from({ length: 200 }, () => "/ws/dense.txt");
    const result = await statMany(repeated, {
      statFile: async (filePath) => {
        calls.push(filePath);
        return fakeStat();
      },
    });

    expect(calls).toEqual(["/ws/dense.txt"]);
    expect([...result.stats.keys()]).toEqual(["/ws/dense.txt"]);
    expect(result.errors.size).toBe(0);
  });

  it("keeps the in-flight count at or below the concurrency limit", async () => {
    let inFlight = 0;
    let peak = 0;
    const paths = Array.from({ length: 40 }, (_, index) => `/ws/f${index}.txt`);
    await statMany(paths, {
      concurrency: 4,
      statFile: async () => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 1));
        inFlight -= 1;
        return fakeStat();
      },
    });

    expect(peak).toBeLessThanOrEqual(4);
    expect(peak).toBeGreaterThan(1);
  });

  it("reports failures per path instead of aborting the batch", async () => {
    const result = await statMany(["/ws/ok.txt", "/ws/missing.txt"], {
      statFile: async (filePath) => {
        if (filePath.endsWith("missing.txt")) throw new Error("ENOENT");
        return fakeStat();
      },
    });

    expect(result.stats.has("/ws/ok.txt")).toBe(true);
    expect(result.stats.has("/ws/missing.txt")).toBe(false);
    expect(result.errors.get("/ws/missing.txt")).toBeInstanceOf(Error);
  });
});
