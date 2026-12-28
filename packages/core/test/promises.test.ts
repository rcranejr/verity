import { describe, expect, it } from "vitest";
import { keptRecord, nextFriday, promiseState } from "../src/index.js";

describe("promises", () => {
  it("says whether a promise was kept", () => {
    const s = (due: string, keptOn: string | null) => promiseState({ due, keptOn }, "2027-01-06");
    expect([s("2027-01-08", null), s("2027-01-06", null), s("2027-01-05", null), s("2027-01-05", "2027-01-05"), s("2027-01-05", "2027-01-06")]).toEqual(["open", "due", "late", "kept", "kept_late"]);
    expect(keptRecord([{ due: "2027-01-08", keptOn: null }, { due: "2027-01-05", keptOn: null }, { due: "2027-01-05", keptOn: "2027-01-04" }], "2027-01-06")).toEqual({ kept: 1, due: 2 });
  });
  it("picks the coming Friday", () => {
    expect([nextFriday("2027-01-04"), nextFriday("2027-01-07"), nextFriday("2027-01-08"), nextFriday("2027-01-09")]).toEqual(["2027-01-08", "2027-01-08", "2027-01-15", "2027-01-15"]);
  });
});
