import { describe, expect, it } from "vitest";
import { buildActions, meetingBrief, openGaps, zonedDayBounds, type TodayDeal } from "../src/index.js";

const now = new Date("2026-12-18T14:00:00Z");
const verified = (keys: string[]) => (["why_change", "worth", "decider", "champion", "process", "criteria", "competition", "why_now"] as const)
  .map((key) => ({ key, status: keys.includes(key) ? "verified" as const : "missing" as const }));
const deal = (over: Partial<TodayDeal>): TodayDeal => ({
  id: "d1", name: "Ridgeline", amount: 184_000, closeDate: "2026-12-27", repCategory: "commit", evidenceCategory: "pipeline",
  questions: verified(["why_change", "worth", "decider", "champion", "process", "criteria", "competition"]), recentActivities: 4,
  accountId: null, planStatus: "ready", ...over,
});

describe("Today actions", () => {
  it("ranks a big commit deal's only gap first and says it's the only one", () => {
    const actions = buildActions({ now, deals: [deal({}), deal({ id: "d2", name: "Summit", amount: 48_000, repCategory: "pipeline" })],
      followUps: [{ id: "f1", dealName: "Kestrel", amount: 62_000, meetingTitle: "yesterday's demo", nextSteps: 3 }],
      pendingUpdates: { count: 6, fields: ["Next step", "Close date"], amount: 292_000 }, forecast: null });
    expect(actions[0]!.context).toBe("Ridgeline · $184K");
    expect(actions[0]!.detail).toContain('"Why now?" is the only gap left');
    expect(actions.map((a) => a.kind)).toEqual(["close_gap", "crm_updates", "follow_up", "close_gap"]);
  });

  it("puts an unsubmitted forecast and a silent commit deal on the list", () => {
    const actions = buildActions({ now, deals: [deal({ recentActivities: 0 })], followUps: [],
      pendingUpdates: { count: 0, fields: [], amount: 0 }, forecast: { checkpoint: 8, submitted: false, atStake: 230_000 } });
    expect(actions.map((a) => a.kind)).toContain("submit_forecast");
    expect(actions.map((a) => a.kind)).toContain("re_engage");
  });

  it("orders gaps: contradicted first, then missing, then only claimed", () => {
    const g = openGaps([{ key: "champion", status: "claimed" }, { key: "competition", status: "missing" }, { key: "process", status: "at_risk" }, { key: "worth", status: "verified" }]);
    expect(g.map((x) => x.key)).toEqual(["process", "competition", "champion"]);
  });
});

describe("Pre-call brief", () => {
  it("sets the goal from the biggest gap and lists contradictions and unconfirmed people as risks", () => {
    const b = meetingBrief({ dealName: "Ridgeline", stage: "proposal", isNewDeal: false,
      questions: [{ key: "process", status: "at_risk" }, { key: "why_now", status: "missing" }, { key: "worth", status: "verified" }],
      contradictions: [{ summary: "Legal usually takes a month on new vendors", speaker: "Dana Ortiz" }], competition: [],
      stakeholders: [{ name: "Kevin Wu", title: "CIO", role: null, visionConfirmed: false }], openSteps: [] });
    expect(b.goal).toContain('"How do they buy?"');
    expect(b.questions.map((q) => q.key)).toEqual(["process", "why_now"]);
    expect(b.risks).toEqual(["Dana Ortiz: Legal usually takes a month on new vendors", "Role not confirmed: Kevin Wu (CIO)"]);
  });
  it("gives a new deal a discovery goal", () => {
    expect(meetingBrief({ dealName: "Summit", stage: "discovery", isNewDeal: true, questions: [], contradictions: [], competition: [], stakeholders: [], openSteps: [] }).goal)
      .toContain("Find the pain");
  });
});

describe("Day bounds in the rep's time zone", () => {
  it("finds midnight to midnight in New York, including across daylight saving", () => {
    const b = zonedDayBounds(new Date("2026-12-18T03:30:00Z"), "America/New_York");
    expect(b.start.toISOString()).toBe("2026-12-17T05:00:00.000Z");
    expect(b.end.toISOString()).toBe("2026-12-18T05:00:00.000Z");
    expect(zonedDayBounds(new Date("2026-07-04T16:00:00Z"), "America/New_York").start.toISOString()).toBe("2026-07-04T04:00:00.000Z");
    expect(b.label).toBe("Thursday, December 17");
  });
});
