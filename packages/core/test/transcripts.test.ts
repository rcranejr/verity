import { describe, expect, it } from "vitest";
import { assignSides, parseVtt } from "../src/index.js";

const zoom = `WEBVTT

1
00:12:41.200 --> 00:12:45.900
Dana Ortiz: We lose about 40 hours a week

2
00:12:46.000 --> 00:12:48.100
Dana Ortiz: re-routing trucks by hand.

3
00:12:49.000 --> 00:12:52.000
Jordan Reyes: That's a lot of time.
`;

const teams = `WEBVTT

00:00:03.500 --> 00:00:07.000
<v Marcus Lee>If the numbers hold, I sign it.</v>

01:02:05.000 --> 01:02:09.000
<v Jordan Reyes>Great, I'll send the order form.</v>
`;

describe("transcript import", () => {
  it("reads Zoom files and merges a speaker's consecutive cues into one turn", () => {
    const lines = parseVtt(zoom);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ speaker: "Dana Ortiz", atLabel: "12:41", text: "We lose about 40 hours a week re-routing trucks by hand." });
    expect(lines[1]).toMatchObject({ seq: 2, speaker: "Jordan Reyes" });
  });

  it("reads Teams files, including hour-long calls", () => {
    const lines = parseVtt(teams);
    expect(lines.map((l) => [l.speaker, l.atLabel])).toEqual([["Marcus Lee", "0:03"], ["Jordan Reyes", "1:02:05"]]);
  });

  it("marks our own people as seller side and everyone else as buyer side", () => {
    const sides = assignSides(parseVtt(teams), ["jordan reyes"]).map((l) => l.side);
    expect(sides).toEqual(["buyer", "seller"]);
  });

  it("ignores files with no speech", () => {
    expect(parseVtt("WEBVTT\n\nNOTE nothing here")).toEqual([]);
  });
});

describe("seller matching", () => {
  it("ignores case, punctuation and extra spaces in speaker names", () => {
    const lines = assignSides([{ seq: 0, atSeconds: 1, atLabel: "0:01", speaker: "RIck  Crane", text: "Hi" }, { seq: 1, atSeconds: 2, atLabel: "0:02", speaker: "Dana Ortiz", text: "Hello" }], ["Rick Crane."]);
    expect(lines.map((l) => l.side)).toEqual(["seller", "buyer"]);
  });
});
