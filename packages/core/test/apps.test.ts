import { describe, expect, it } from "vitest";
import { APP_ACTIONS, APP_EXAMPLES, APP_FEATURES, appActionsFor, appDef, appFeature, appFromWords, appProblems, canGroupBy, FEATURES, mayOpen, RECORD_SOURCES, sourceFields, type ActionAccess, type AppBlock, type BuiltApp, type SalesStage, type ScreenOf } from "../src/index.js";

const stages = [{ key: "discovery", label: "Discovery" }, { key: "proposal", label: "Proposal" }] as SalesStage[];
const fieldsOf = (of?: ScreenOf) => sourceFields(of, stages, []);
const read = (m: string, now: BuiltApp | null = null) => appFromWords(m, now, fieldsOf);
const parts = (a: BuiltApp | null) => a?.def.blocks.map((b: AppBlock) => (b.kind === "records" ? b.of ?? "deals" : b.kind === "feature" ? b.feature : b.kind === "action" ? `${b.action}${b.open ? "!" : ""}` : "text"));
const app = (...blocks: AppBlock[]): BuiltApp => ({ name: "Mine", roles: [], def: { blocks } });
const who = (role: string, more: Partial<ActionAccess> = {}): ActionAccess => ({ role, features: FEATURES.map((f) => f.key), vibe: false, claude: true, ...more }) as ActionAccess;

describe("what an app can be made of", () => {
  it("has working defaults for every kind of record", () => {
    for (const s of RECORD_SOURCES) {
      const fields = fieldsOf(s.key), keys = fields.map((f) => f.key);
      expect(s.columns.filter((c) => !keys.includes(c)), s.key).toEqual([]);
      expect(canGroupBy(fields.find((f) => f.key === s.group)!), s.key).toBe(true);
      expect(appProblems(app({ kind: "records", of: s.key, view: "board", filters: [], columns: s.columns, groupBy: s.group, sort: s.sort, ask: null }), fieldsOf), s.key).toEqual([]);
    }
  });
  it("finds every feature by its own name", () => {
    for (const f of APP_FEATURES) {
      if (f.key === "customer" || f.key === "ask" || f.key === "notifications" || f.key === "users") continue; // asked for as "customer page" and so on
      expect(parts(read(`an app with the ${f.label}`).app), f.label).toEqual([f.key]);
    }
  });
  it("finds every action by its own name", () => {
    for (const [k, a] of Object.entries(APP_ACTIONS)) expect(parts(read(`my deals and a button to "${a.label}"`).app), a.label).toEqual(["deals", k].sort((x) => (x === k ? -1 : 1)));
  });
  it("refuses what Selverity doesn't have", () => {
    expect(appProblems(app({ kind: "feature", feature: "payroll" }), fieldsOf)).toEqual(['Selverity has no feature called "payroll".']);
    expect(appProblems(app({ kind: "action", action: "delete_everything" }), fieldsOf)).toEqual(['Selverity has no action called "delete_everything".']);
    expect(appProblems(app(), fieldsOf)).toEqual(["Add at least one part."]);
  });
  it("still reads screens saved before apps had parts", () => {
    expect(appDef({ view: "list", filters: [], columns: ["amount"] }).blocks).toEqual([{ kind: "records", view: "list", filters: [], columns: ["amount"] }]);
  });
  it("gives each person only what's theirs", () => {
    expect(mayOpen(appFeature("team_forecast")!, who("rep"))).toBe(false);
    expect(mayOpen(appFeature("team_forecast")!, who("manager"))).toBe(true);
    expect(mayOpen(appFeature("forecast")!, who("rep", { features: [] }))).toBe(false);
    expect(mayOpen(appFeature("journey")!, who("admin"))).toBe(false);
    expect(appActionsFor(who("rep"))).toContain("log");
    expect(appActionsFor(who("csm"))).not.toContain("forecast_call");
  });
});

describe("an app read from words alone", () => {
  it("builds every example whole", () => {
    for (const x of APP_EXAMPLES) { const r = read(x); expect([x, r.reply, r.app && appProblems(r.app, fieldsOf)]).toEqual([x, "Here it is.", []]); }
  });
  it("puts records, features and buttons together", () => {
    expect(parts(read("My week: my meetings, overdue promises and my forecast").app)).toEqual(["meetings", "promises", "forecast"]);
    expect(parts(read("Accounts with their buying signals, and a button to log outreach").app)?.slice(1)).toEqual(["accounts", "signals"]);
    expect(read("open SE requests with a button to take a request on each row").app!.def.blocks[0]).toMatchObject({ of: "se_requests", actions: ["se_take"] });
    expect(read("my meetings and overdue promises in tabs")).toMatchObject({ reply: "Here it is.", app: { def: { blocks: [{ of: "meetings", tab: "Meetings", filters: [{ field: "mine" }, { field: "kind", value: ["meeting"] }] }, { of: "promises" }] } } });
    expect(read("my forecast and monday review in tabs").app!.def.blocks.map((b) => b.tab)).toEqual(["Forecast", "Monday review"]);
    expect(parts(read("a tool to add a new prospect account").app)).toEqual(["account_add!"]);
    expect(read("Create a screen for all my proposals with summaries").app!.def.blocks).toMatchObject([{ of: "proposals", filters: [{ field: "mine", value: true }] }]);
  });
  it("adds to, changes and takes parts out of the app in hand", () => {
    let a = read("deals over $50k").app;
    a = read("add my forecast", a).app; expect(parts(a)).toEqual(["deals", "forecast"]);
    a = read("only over $100k", a).app; expect(a!.def.blocks[0]).toMatchObject({ filters: [{ field: "amount", op: "over", value: 100000 }] }); expect(parts(a)).toEqual(["deals", "forecast"]);
    a = read("add a button to submit my forecast", a).app; expect(parts(a)).toEqual(["deals", "forecast", "forecast_call"]);
    a = read("remove the forecast", { ...a!, def: { blocks: a!.def.blocks.slice(0, 2) } }).app; expect(parts(a)).toEqual(["deals"]);
  });
  it("keeps the rules, and says what it couldn't use", () => {
    expect(read("Let reps mark value as confirmed")).toMatchObject({ app: null, rule: expect.stringContaining("Only the buyer confirms") });
    expect(read("my meetings in Germany").reply).toContain('"germany"');
    expect(read("what's the weather").app).toBeNull();
  });
});
