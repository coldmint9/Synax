import { expect, it } from "vitest";
import { leaseOwnedBy } from "../execution-lease-policy.js";

it("lets the registered owner settle a run whose lease the projection dropped", () => {
  
  expect(leaseOwnedBy(undefined, "epoch-1")).toBe(true);
  expect(leaseOwnedBy({}, "epoch-1")).toBe(true);
});

it("keeps a superseded executor quiet", () => {
  expect(leaseOwnedBy({ epoch: "epoch-2" }, "epoch-1")).toBe(false);
});

it("keeps the owner writing under its own lease", () => {
  expect(leaseOwnedBy({ epoch: "epoch-1" }, "epoch-1")).toBe(true);
});
