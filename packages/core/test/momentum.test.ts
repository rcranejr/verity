import { describe, expect, it } from "vitest";
import { buildActions, evidenceGain, leaderTip, paceStatus, pipelineRunway, projectRunway, truthStreak, whatWouldItTake, dayKey, type RunwayInput } from "../src/index.js";

describe("evidence gain", () => {
  it("is an eighth of the deal for a missing question, less for a claimed one, nothing when verified", () => {
    expect(evidenceGain(184_000, 0)).toBe(23_000);
    expect(evidenceGain(184_000, 0.25)).toBe(17_250);
    expect(evidenceGain(184_000, 1)).toBe(0);
    expect(evidenceGain(184_000, -0.5)).toBe(23_000); // a contradiction can be fixed, but never adds more than a full answer
  });

  it("shows on the Today move that closes the gap, with the exact ask", () => {
    const [move] = buildActions({
      now: new Date("2026-12-18T14:00:00Z"),
      deals: [{ id: "d1", name: "Ridgeline", amount: 184_000, closeDate: "2026-12-27", repCategory: "commit", evidenceCategory: "best_case",
        questions: [{ key: "process", status: "at_risk", value: -0.5 }], recentActivities: 3, accountId: null, planStatus: "ready" }],
      followUps: [], pendingUpdates: { count: 0, fields: [], amount: 0 }, forecast: null,
    });
    expect(move).toMatchObject({ kind: "close_gap", worth: 23_000, atStake: 184_000, dealId: "d1", questionKey: "process" });
    expect(move!.ask).toMatch(/signed contract/);
  });
});

describe("what would it take", () => {
  it("puts the close plan first because Commit needs it, then the other gaps by what they add", () => {
    const t = whatWouldItTake({
      id: "k", name: "Kestrel", amount: 62_000, evidenceCategory: "best_case",
      questions: [
        { key: "why_change", status: "verified", value: 1 },
        { key: "decider", status: "missing", value: 0 },
        { key: "process", status: "claimed", value: 0.25 },
        { key: "why_now", status: "claimed", value: 0.25 },
      ],
    });
    expect(t.commitNeeds.map((n) => n.key)).toEqual(["process"]);
    expect(t.alsoOpen.map((n) => n.key)).toEqual(["decider", "why_now"]);
    expect(t.alsoOpen[0]!.worth).toBe(7_750);
  });
});

describe("truth streak", () => {
  it("counts working days in a row, skips weekends, and doesn't break before today is over", () => {
    // Friday 2026-12-18. Verified Mon-Thu this week and Fri of last week.
    const days = ["2026-12-11", "2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17"];
    const s = truthStreak(days, "2026-12-18");
    expect(s.days).toBe(5);
    expect(s.today).toBe(false);
    expect(s.week.map((d) => d.hit)).toEqual([true, true, true, true, false]);
    expect(truthStreak([...days, "2026-12-18"], "2026-12-18").days).toBe(6);
    // On a Monday the boxes still show the run from last week.
    const mon = truthStreak([...days, "2026-12-18"], "2026-12-21");
    expect(mon.days).toBe(6);
    expect(mon.week.map((d) => d.day).join("")).toBe("TWTFM");
    expect(mon.week.map((d) => d.hit)).toEqual([true, true, true, true, false]);
    expect(truthStreak(["2026-12-16"], "2026-12-18").days).toBe(0); // missed Thursday
  });

  it("reads the day in the rep's time zone", () => {
    expect(dayKey(new Date("2026-12-18T03:00:00Z"), "America/New_York")).toBe("2026-12-17");
  });
});

describe("pipeline runway", () => {
  const base: RunwayInput = {
    nextQuota: 600_000, winRate: 0.3, avgDeal: 55_000, meetingToDeal: 1 / 3, backed: 1_140_000, unverified: 420_000,
    weeksLeft: 6, meetingsThisWeek: 4, weeklyMeetings: [9, 8, 8, 5, 5, 5, 5], touches7d: 71, landed7d: 22,
  };

  it("works back from quota to a weekly first-meeting goal", () => {
    const r = pipelineRunway(base);
    expect(r.targetCoverage).toBe(3.3);
    expect(r.needed).toBe(1_980_000);
    expect(r.toBuild).toBe(840_000);
    expect(r.weeklyGoal).toBe(8);        // 840K / 55K / 6 weeks = 2.5 deals a week; at 1 in 3, 8 meetings
    expect(r.pace).toBe(5);
    expect(r.weeksOnPace).toBe(0);
    expect(r.landedRate).toBe(31);
    expect(r.unverified).toBe(420_000);  // shown, never counted
  });

  it("projects the shortfall at any pace and how many more meetings close it", () => {
    const r = pipelineRunway(base);
    const at5 = projectRunway(r, 5);
    expect(at5.coverage).toBe(2.8);
    expect(at5.short).toBe(290_000);
    expect(at5.extraMeetings).toBe(3);
    expect(projectRunway(r, 8).short).toBe(0);
    expect(r.atPace).toEqual(at5);
  });

  it("uses sensible defaults when there's no history and needs no meetings when already covered", () => {
    const r = pipelineRunway({ ...base, winRate: null, avgDeal: null, backed: 3_000_000 });
    expect(r.winRate).toBe(0.3);
    expect(r.weeklyGoal).toBe(0);
  });

  it("reads each rep the way a manager would", () => {
    expect(paceStatus(pipelineRunway({ ...base, touches7d: 74, landed7d: 7 })).label).toBe("Busy, not landing");
    expect(paceStatus(pipelineRunway({ ...base, backed: 300_000, meetingsThisWeek: 1, weeklyMeetings: [1, 0] })).label).toBe("Living off this quarter");
    expect(paceStatus(pipelineRunway({ ...base, weeklyMeetings: [9, 9, 9, 9] })).label).toBe("Building next quarter");
    expect(paceStatus(pipelineRunway(base)).label).toBe("Behind this week");
  });
});

describe("leader tip", () => {
  it("picks the biggest forecast deal and the first rule that fires", () => {
    const t = leaderTip({ deals: [
      { name: "Halcyon", amount: 46_000, repCategory: "commit", buyerVoices: 1, unmetExecutive: null, quietDays: 2 },
      { name: "Ridgeline", amount: 184_000, repCategory: "commit", buyerVoices: 3, unmetExecutive: "Kevin Wu, CIO, joined Oct 2026", quietDays: 1 },
    ] });
    expect(t.tip).toMatch(/Kevin Wu hasn't met you/);
    expect(leaderTip({ deals: [{ name: "Halcyon", amount: 46_000, repCategory: "commit", buyerVoices: 1, unmetExecutive: null, quietDays: 2 }] }).tip).toMatch(/Single-threaded/);
    expect(leaderTip({ deals: [] }).tip).toMatch(/next step/);
  });
});
