import { describe, expect, it } from "vitest";
import { actionInWords, ASK_ACTIONS, askActionsFor, checkActionValue, chooseTargets, fillAction, imperative, pageInWords, replyFits, replyInWords, type AskActionDef, type AskActionKey } from "../src/index.js";

const all = Object.keys(ASK_ACTIONS) as AskActionKey[];
const read = (p: string) => actionInWords(p, all);

describe("a typed reply to a card", () => {
  it("reads short replies as yes or no, and anything longer as a new prompt", () => {
    for (const t of ["confirm", "Confirm.", "yes", "yes, save it", "ok", "do it", "Save the changes", "looks good", "yes please"]) expect(replyInWords(t), t).toMatchObject({ kind: "yes", verb: null });
    for (const t of ["no", "Cancel", "never mind", "don't save", "cancel it"]) expect(replyInWords(t), t).toEqual({ kind: "no" });
    expect(replyInWords("confirm all")).toMatchObject({ all: true });
    for (const t of ["Confirm Dana is the champion", "yes but change the date to Friday", "save the Ridgeline note", "no one has confirmed it", "stop the digest", "Did they confirm?"]) expect(replyInWords(t), t).toBeNull();
  });
  it("saves only the card the word fits, and asks for a locked card's own word", () => {
    const yes = (t: string) => replyInWords(t) as Extract<ReturnType<typeof replyInWords>, { kind: "yes" }>;
    expect(replyFits(yes("approve"), { button: "Approve" })).toBe("yes");
    expect(replyFits(yes("approve"), { button: "Reject" })).toBe("other");
    expect(replyFits(yes("confirm"), { button: "Submit the team call", say: "submit" })).toBe("say");
    expect(replyFits(yes("submit it"), { button: "Submit the team call", say: "submit" })).toBe("yes");
  });
});

describe("the change a prompt asks for", () => {
  it("finds it, however politely it's put", () => {
    expect(read("Can you please approve the CRM updates?")).toBe("approve_crm");
    expect(read("confirm Dana as the champion")).toBe("person_role");
    expect(read("Mark the legal step done")).toBe("mutual_edit");
    expect(read("Give Lena Vibe access")).toBe("user_edit");
    expect(read("Start a deal with Harbor for $60K")).toBe("deal_start");
    expect(read("Mark Ridgeline as won")).toBe("deal_close");
    for (const p of ["Start a proposal for the Ridgeline deal", "We lost the champion at Ridgeline", "Open the Ridgeline deal"]) expect(["deal_start", "deal_close"]).not.toContain(read(p));
    expect(imperative("Please could you turn off the digest")).toBe("turn off the digest");
  });
  it("never reads a question, a report or a deal's basics as one of these", () => {
    for (const p of ["Who approved the CRM updates?", "Has Dana approved the discount?", "What did we change in the plan", "Dana said legal starts Monday", "Set the next step on Ridgeline to approve the CRM updates", "Move Ridgeline to best case", "Tell me about the evidence for Ridgeline"]) expect(read(p), p).toBeNull();
  });
  it("keeps every change behind its role, plan and Vibe access", () => {
    const rep = askActionsFor({ role: "rep", features: [], vibe: false, claude: false });
    for (const k of ["user_edit", "user_add", "module", "team_call", "review_deal", "discount_ok", "vibe_decide", "se_take", "renewal_stage", "play_rewrite", "proposal_send"]) expect(rep).not.toContain(k);
    expect(rep).toContain("approve_crm");
    expect(askActionsFor({ role: "admin", features: ["claude_builder"], vibe: false, claude: true })).not.toContain("vibe_decide");
  });
  it("sends what a card can't do to its page", () => {
    const go = (p: string, ok = true) => pageInWords(p, () => ok)?.to ?? null;
    expect(go("Add a gate for legal review")).toBe("/vibe");
    expect(go("Connect HubSpot")).toBe("/admin/integrations");
    expect(go("Connect HubSpot", false)).toBeNull();
    expect(go("What gate is Halcyon at?")).toBeNull();
  });
});

describe("filling a card in", () => {
  it("takes values from the words, and keeps Claude's only where they hold up", () => {
    const f = ASK_ACTIONS.value_add.fields;
    expect(fillAction(f, "Add a saving of $120k a year for less overtime to Ridgeline", "2026-12-22")).toEqual({ amount: 120000, kind: "annual", label: "Less overtime" });
    expect(fillAction(f, "Add a saving", "2026-12-22", { amount: 500000, kind: "monthly", label: "Fuel" })).toEqual({ label: "Fuel" });
    expect(fillAction(ASK_ACTIONS.mutual_edit.fields, "Move the legal step to January 15", "2026-12-22")).toEqual({ dueDate: "2027-01-15" });
  });
  it("chooses a record only when the words settle it", () => {
    const t = [{ id: "1", label: "Ridgeline: Dana Ortiz" }, { id: "2", label: "Ridgeline: Marcus Lee" }];
    const one = ASK_ACTIONS.person_role as AskActionDef;
    expect(chooseTargets(one, t, "Confirm Dana as the champion", null, () => false)).toEqual(["1"]);
    expect(chooseTargets(one, t, "Set the champion", null, () => false)).toEqual([]);
    expect(chooseTargets(ASK_ACTIONS.approve_crm as AskActionDef, t, "Approve the updates", null, () => false)).toEqual(["1", "2"]);
  });
  it("refuses values that aren't real", () => {
    expect(checkActionValue({ key: "d", label: "Due", type: "date" }, "2027-02-31").ok).toBe(false);
    expect(checkActionValue({ key: "n", label: "Discount", type: "number", max: 100 }, "120").ok).toBe(false);
    expect(checkActionValue({ key: "n", label: "Amount", type: "number" }, "$1,200")).toEqual({ ok: true, value: 1200 });
  });
});
