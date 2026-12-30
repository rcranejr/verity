import { describe, expect, it } from "vitest";
import { buyerEmailProblem, websiteProblem, domainOfWebsite, emailLines, matchConversation, pickDeal } from "../src/index.js";

describe("capture matching", () => {
  const accounts = [{ id: "ridge", domain: "ridgeline.com" }, { id: "tide", domain: "tidewater.io" }, { id: "none", domain: null }];

  it("matches the buyer side by company domain, ignoring our people and personal mail", () => {
    const m = matchConversation(["jordan@northwind.com", "Dana@Ridgeline.com", "ops@eu.ridgeline.com", "pat@gmail.com", "x@tidewater.io"], ["northwind.com"], accounts);
    expect(m.accountId).toBe("ridge");
    expect(m.buyers).toEqual(["dana@ridgeline.com", "ops@eu.ridgeline.com"]);
    expect(m.external).toContain("pat@gmail.com");
    expect(matchConversation(["jordan@northwind.com", "a@unknown.com"], ["northwind.com"], accounts).accountId).toBeNull();
    expect(matchConversation(["jordan@northwind.com", "sam@northwind.com"], ["northwind.com"], accounts).external).toEqual([]);
  });

  it("reads a website as a domain", () => {
    expect(domainOfWebsite("https://www.Ridgeline.com/about")).toBe("ridgeline.com");
    expect(domainOfWebsite("tidewater.io")).toBe("tidewater.io");
    expect(domainOfWebsite("not a site")).toBeNull();
  });

  it("puts a conversation on the user's own open deal first", () => {
    const deals = [
      { id: "a", ownerId: "other", isClosed: false, closeDate: "2027-01-10" },
      { id: "b", ownerId: "me", isClosed: false, closeDate: "2027-03-01" },
      { id: "c", ownerId: "me", isClosed: true, closeDate: "2026-12-01" },
    ];
    expect(pickDeal(deals, "me")!.id).toBe("b");
    expect(pickDeal(deals, "someone")!.id).toBe("a");
    expect(pickDeal([deals[2]!], "me")).toBeNull();
  });

  it("keeps only what the sender wrote, not the quoted thread or signature", () => {
    const lines = emailLines("Hi Jordan,\n\nWe need this live before March 15 because our peak starts early.\nThe CFO signs anything over $200K.\n\n--\nDana Ortiz\n\nOn Tue, Jordan wrote:\n> Are we on for April?");
    expect(lines.join(" ")).toContain("CFO signs anything over $200K");
    expect(lines.join(" ")).not.toContain("April");
    expect(lines.join(" ")).not.toContain("Dana Ortiz");
  });
});

describe("websiteProblem", () => {
  it("refuses a website that would let someone else answer as the buyer", () => {
    for (const s of ["ridgeline.com", "https://www.ridgeline.co.uk/about"]) expect(websiteProblem(s, ["us.com"]), s).toBeNull();
    for (const s of ["us.com", "mail.us.com"]) expect(websiteProblem(s, ["us.com"])).toContain("your own company");
    expect(websiteProblem("us.com", ["mail.us.com"])).toContain("your own company");
    expect(websiteProblem("gmail.com", [])).toContain("personal mail");
    expect(websiteProblem("co.uk", [])).toContain("whole website");
    for (const s of ["", "ridgeline", "com"]) expect(websiteProblem(s, []), s).toContain("Enter a website");
  });
});

describe("buyerEmailProblem", () => {
  it("accepts only an address that can stand for the buyer", () => {
    expect(buyerEmailProblem("dana@ridgeline.com", ["us.com"], "ridgeline.com")).toBeNull();
    expect(buyerEmailProblem("dana@eu.ridgeline.com", ["us.com"], "ridgeline.com")).toBeNull();
    expect(buyerEmailProblem("dana@ridgeline.com", ["us.com"], null)).toBeNull();
    expect(buyerEmailProblem("me@us.com", ["us.com"], null)).toContain("your own company");
    expect(buyerEmailProblem("me@mail.us.com", ["us.com"], null)).toContain("your own company");
    expect(buyerEmailProblem("dana@gmail.com", ["us.com"], null)).toContain("personal mailbox");
    expect(buyerEmailProblem("dana@notridgeline.com", ["us.com"], "ridgeline.com")).toContain("ridgeline.com");
    expect(buyerEmailProblem("dana", [], null)).toContain("isn't an email");
  });
});
