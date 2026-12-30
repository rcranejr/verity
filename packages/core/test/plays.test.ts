import { describe, expect, it } from "vitest";
import { pickContact, playDraft, whyNow, type PlayInput } from "../src/index.js";

const base: PlayInput = {
  account: "Ridgeline", repName: "Jordan Reyes",
  signal: { headline: "Ridgeline opened a new hazmat terminal in Ohio", detail: null, source: "news", at: "2027-01-05", person: null },
  trigger: { term: "Hazmat incident", text: "A spill, a DOT audit or a new hazmat contract" },
  play: { product: "Route Guard", opener: "Congrats on the Ohio terminal. New hazmat lanes usually mean a DOT audit within the year." },
  usualBuyer: { term: "Safety director", text: "Signs off on anything drivers carrying hazmat touch" },
  measure: { term: "Incident rate", text: "Incidents per million miles" }, proof: null,
  stakeholders: [{ name: "Kevin Wu", title: "CIO", email: null, role: "champion" }, { name: "Ana Diaz", title: "Director of Safety", email: "ana@ridge.test", role: null }],
  room: null,
};

describe("plays from signals", () => {
  it("contacts the person in the signal, else the role this vertical buys through, else the champion", () => {
    expect(pickContact({ ...base, signal: { ...base.signal!, person: { name: "Sam Lee", title: "VP Ops", email: null } } })!.name).toBe("Sam Lee");
    expect(pickContact(base)).toMatchObject({ name: "Ana Diaz", why: "Safety director is who usually buys at companies like Ridgeline." });
    expect(pickContact({ ...base, usualBuyer: null })).toMatchObject({ name: "Kevin Wu", why: "Your champion on the account plan." });
    expect(pickContact({ ...base, usualBuyer: null, stakeholders: [] })).toBeNull();
  });

  it("says why now in plain facts and drafts a first touch from them only", () => {
    expect(whyNow(base)).toEqual([
      "Ridgeline opened a new hazmat terminal in Ohio",
      "For companies like this, hazmat incident usually means: A spill, a DOT audit or a new hazmat contract.",
      "They measure incident rate: Incidents per million miles.",
    ]);
    const d = playDraft(base, pickContact(base));
    expect(d.subject).toBe("Hazmat incident at Ridgeline");
    expect(d.body.startsWith("Ana,\n\nCongrats on the Ohio terminal.")).toBe(true);
    expect(d.body).toContain("through Route Guard.");
    expect(d.body.endsWith("Jordan")).toBe(true);
    expect(d.followUps.map((f) => f.afterDays)).toEqual([3, 7]);
  });
});
