/**
 * Made-up CRM data for a test account: companies, the people on each buying team, and deals spread across
 * every stage, closing this quarter and next. Deterministic for a given seed, so a run can be reproduced.
 * Only ever written to a test CRM, from the sandbox company on staging.
 */
import type { CrmStage } from "./types.js";

export interface TestCompany { name: string; domain: string; industry: string }
export interface TestContact { firstName: string; lastName: string; email: string; jobTitle: string }
export interface TestDeal { name: string; amount: number; closeDate: string; stageId: string; pipelineId: string | null }
export interface TestPlan { companies: { company: TestCompany; contacts: TestContact[]; deals: TestDeal[] }[] }

const COMPANIES: [string, string][] = [
  ["Northwind Freight", "Logistics"], ["Bluefin Labs", "Biotech"], ["Cobalt Retail Group", "Retail"], ["Delta Health Partners", "Healthcare"],
  ["Evergreen Grocers", "Grocery"], ["Foxglove Insurance", "Insurance"], ["Granite Manufacturing", "Manufacturing"], ["Harbor Point Bank", "Banking"],
];
const FIRST = ["Dana", "Marcus", "Priya", "Kevin", "Ana", "Tom", "Leah", "Sam", "Nina", "Owen", "Grace", "Raj"];
const LAST = ["Ortiz", "Lee", "Shah", "Wu", "Silva", "Reed", "Park", "Okafor", "Brooks", "Hale", "Moss", "Patel"];
const TITLES = [["VP Operations", "CFO", "Director of IT"], ["Head of Revenue Operations", "CEO", "IT Manager"]];
const PRODUCTS = ["Platform", "Pilot", "Expansion", "Renewal", "Analytics add-on"];

/** Small seeded random generator, so the same seed gives the same data. */
function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) % 1_000_000) / 1_000_000; };
}

export function buildTestPlan(stages: CrmStage[], now: Date, seed = 42, companyCount = 6): TestPlan {
  const r = rng(seed);
  const open = stages.filter((s) => !s.isClosed);
  const won = stages.find((s) => s.isWon);
  const lost = stages.find((s) => s.isClosed && !s.isWon);
  const q0 = Math.floor(now.getUTCMonth() / 3) * 3;
  const date = (monthOffset: number, day: number) => new Date(Date.UTC(now.getUTCFullYear(), q0 + monthOffset, day)).toISOString().slice(0, 10);
  const companies = COMPANIES.slice(0, companyCount).map(([name, industry], i) => {
    // example.com is reserved for testing (never a real person's mailbox), and CRMs accept it as a valid email domain.
    const domain = `${name.toLowerCase().replace(/[^a-z]+/g, "")}.example.com`;
    const contacts = TITLES[i % 2]!.map((jobTitle, j) => {
      const firstName = FIRST[(i * 3 + j) % FIRST.length]!;
      const lastName = LAST[(i * 5 + j * 2) % LAST.length]!;
      return { firstName, lastName, jobTitle, email: `${firstName}.${lastName}@${domain}`.toLowerCase() };
    });
    // One or two deals per company: mostly open across the pipeline, plus a closed-won and a closed-lost overall.
    const deals: TestDeal[] = [];
    const count = i % 3 === 0 ? 2 : 1;
    for (let k = 0; k < count; k++) {
      let stage = open[(i + k * 2) % Math.max(open.length, 1)];
      let close = date(k === 0 ? 2 : 4, 5 + Math.floor(r() * 22));
      if (i === 0 && k === 1 && won) { stage = won; close = date(1, 12); }
      if (i === 4 && lost) { stage = lost; close = date(1, 20); }
      if (!stage) continue;
      deals.push({
        name: `${name} · ${PRODUCTS[(i + k) % PRODUCTS.length]}`,
        amount: Math.round((25_000 + r() * 225_000) / 1000) * 1000,
        closeDate: close, stageId: stage.id, pipelineId: stage.pipelineId ?? null,
      });
    }
    return { company: { name, domain, industry }, contacts, deals };
  });
  return { companies };
}
