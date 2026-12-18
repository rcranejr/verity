/** A single spoken line from a call transcript. */
export interface ParsedLine {
  seq: number;
  atSeconds: number;
  atLabel: string; // "12:41" or "1:02:05"
  speaker: string;
  text: string;
}

const TIME = /^(?:(\d+):)?(\d{1,2}):(\d{2})(?:[.,]\d+)?\s+-->/;

function label(total: number): string {
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = Math.floor(total % 60);
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/**
 * Reads a WebVTT transcript as exported by Zoom ("Name: text") or Microsoft Teams ("<v Name>text</v>").
 * Consecutive cues from the same speaker are merged so each line is one turn of speech.
 */
export function parseVtt(vtt: string): ParsedLine[] {
  const blocks = vtt.replace(/\r\n?/g, "\n").split(/\n{2,}/);
  const out: ParsedLine[] = [];
  for (const block of blocks) {
    const rows = block.split("\n").map((r) => r.trim()).filter(Boolean);
    const timeIdx = rows.findIndex((r) => TIME.test(r));
    if (timeIdx < 0) continue;
    const m = rows[timeIdx]!.match(TIME)!;
    const atSeconds = Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
    let raw = rows.slice(timeIdx + 1).join(" ");
    let speaker = "Unknown";
    const teams = raw.match(/^<v\s+([^>]+)>([\s\S]*?)(?:<\/v>)?$/);
    if (teams) {
      speaker = teams[1]!.trim();
      raw = teams[2]!;
    } else {
      const zoom = raw.match(/^([^:]{1,80}):\s+([\s\S]+)$/);
      if (zoom) {
        speaker = zoom[1]!.trim();
        raw = zoom[2]!;
      }
    }
    const text = raw.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    if (!text) continue;
    const prev = out[out.length - 1];
    if (prev && prev.speaker === speaker) {
      prev.text = `${prev.text} ${text}`;
    } else {
      out.push({ seq: out.length + 1, atSeconds, atLabel: label(atSeconds), speaker, text });
    }
  }
  return out;
}

/** Seller-side if the speaker matches one of our own people; everyone else on the call is the buyer side. */
export function assignSides(lines: ParsedLine[], sellerNames: string[]): (ParsedLine & { side: "buyer" | "seller" })[] {
  const norm = (n: string) => n.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, " ").replace(/\s+/g, " ").trim();
  const sellers = new Set(sellerNames.map(norm));
  return lines.map((l) => ({ ...l, side: sellers.has(norm(l.speaker)) ? "seller" : "buyer" }));
}
