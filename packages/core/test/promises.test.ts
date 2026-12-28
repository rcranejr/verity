import { describe, expect, it } from "vitest";
import { nextFriday, promiseState, promiseTally } from "../src/index.js";

describe("promises", () => {
  it("says whether a promise was kept", () => {
    const s = (due: string, keptOn: string | null) => promiseState({ due, keptOn }, "2027-01-06");
    expect([s("2027-01-08", null), s("2027-01-06", null), s("2027-01-05", null), s("2027-01-05", "2027-01-05"), s("2027-01-05", "2027-01-06")]).toEqual(["open", "due", "late", "kept", "kept_late"]);
    const list = [{ due: "2027-01-08", keptOn: null }, { due: "2027-01-05", keptOn: null }, { due: "2027-01-05", keptOn: "2027-01-04" }];
    expect(promiseTally(list, "2027-01-06")).toBe("1 kept on time, 1 late, 1 still open");
    // Marking the late one done moves it from late to kept late.
    expect(promiseTally(list.map((p, i) => i === 1 ? { ...p, keptOn: "2027-01-06" } : p), "2027-01-06")).toBe("1 kept on time, 1 kept late, 1 still open");
    expect(promiseTally([], "2027-01-06")).toBe("");
  });
  it("picks the coming Friday", () => {
    expect([nextFriday("2027-01-04"), nextFriday("2027-01-07"), nextFriday("2027-01-08"), nextFriday("2027-01-09")]).toEqual(["2027-01-08", "2027-01-08", "2027-01-15", "2027-01-15"]);
  });
});
