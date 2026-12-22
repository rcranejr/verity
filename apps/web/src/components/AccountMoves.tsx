import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type AskView, type Channel, type MoveItem, type MovesData } from "../api";

const STATE: Record<string, { name: string; bg: string; fg: string }> = {
  not: { name: "Not asked", bg: "#f1f5f9", fg: "#64748b" }, asked: { name: "Asked, waiting", bg: "#fef3c7", fg: "#92400e" },
  answered: { name: "Answered", bg: "#eef3f9", fg: "#0f2a4a" }, verified: { name: "Confirmed", bg: "#ccfbf1", fg: "#0f766e" },
};
const STEPS = ["Ask", "Waiting", "Answered", "Confirmed"];
const ORDER = ["not", "asked", "answered", "verified"];
const CHANNELS: { id: Channel; icon: string; name: string }[] = [
  { id: "email", icon: "✉️", name: "Email" }, { id: "meeting", icon: "📅", name: "Meeting" },
  { id: "call", icon: "📞", name: "Next call" }, { id: "task", icon: "✅", name: "HubSpot task" },
];
const TRAIT: Record<string, { name: string; bg: string; fg: string }> = {
  confirmed: { name: "Confirmed", bg: "#ccfbf1", fg: "#0f766e" }, expected: { name: "Usual", bg: "#eef3f9", fg: "#0f2a4a" },
  unknown: { name: "Not known yet", bg: "#fef3c7", fg: "#92400e" }, different: { name: "Different here", bg: "#fee2e2", fg: "#b91c1c" },
};
const KIND: Record<string, string> = { role: "Buying group", buying: "How they buy", step: "Deal step", calendar: "Calendar", trigger: "Trigger", measure: "Their measures", proof: "Proof they trust", objection: "Objection" };
const first = (n: string | null | undefined) => (n ?? "").split(" ")[0] || "";
const ago = (iso: string) => { const d = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000); return d <= 0 ? "today" : d === 1 ? "yesterday" : `${d} days ago`; };
const enc = encodeURIComponent;

/** Three suggested meeting times: the next three weekdays, mid-morning or mid-afternoon. */
function slots() {
  const out: Date[] = []; const d = new Date();
  for (let i = 1; out.length < 3 && i < 10; i++) {
    const x = new Date(d.getFullYear(), d.getMonth(), d.getDate() + i, out.length === 1 ? 14 : 10, 0);
    if (x.getDay() !== 0 && x.getDay() !== 6) out.push(x);
  }
  return out;
}
const gcal = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
function downloadIcs(title: string, body: string, start: Date, email: string | null) {
  const end = new Date(start.getTime() + 30 * 60_000);
  const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Selverity//EN", "BEGIN:VEVENT", `UID:${Date.now()}@verity`, `DTSTAMP:${gcal(new Date())}`,
    `DTSTART:${gcal(start)}`, `DTEND:${gcal(end)}`, `SUMMARY:${title.replace(/[,;]/g, " ")}`, `DESCRIPTION:${body.replace(/\n/g, "\\n").replace(/[,;]/g, " ")}`,
    ...(email ? [`ATTENDEE;RSVP=TRUE:mailto:${email}`] : []), "END:VEVENT", "END:VCALENDAR"].join("\r\n");
  const url = URL.createObjectURL(new Blob([ics], { type: "text/calendar" }));
  const a = document.createElement("a"); a.href = url; a.download = "invite.ics"; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The one-line personality under the account name, the traits behind it, and any timing warnings. */
export function PersonalityBar({ data, accountId, isLeader }: { data: MovesData; accountId: string; isLeader: boolean }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const mark = useMutation({
    mutationFn: (b: { tid: string; state: "different" | "clear" }) => api<MovesData>(`/accounts/${accountId}/traits/${b.tid}`, { method: "POST", body: JSON.stringify({ state: b.state }) }),
    onSuccess: (d) => qc.setQueryData(["moves", accountId], d),
  });
  const p = data.personality;
  if (!p) return null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <button onClick={() => setOpen(!open)} aria-expanded={open} style={{ alignSelf: "flex-start", display: "flex", gap: 8, alignItems: "center", background: "#fff", border: "1px solid var(--line)", borderRadius: 999, padding: "5px 12px", fontSize: 13, cursor: "pointer", font: "inherit" }}>
        <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: 999, background: "#2dd4bf" }} />
        <span><b>{p.label.split(" · ")[0]}</b><span style={{ color: "var(--muted)" }}>{p.label.includes(" · ") ? ` · ${p.label.split(" · ").slice(1).join(" · ")}` : ""}</span></span>
        <span style={{ color: "var(--accent)", fontWeight: 600 }}>{open ? "Hide" : "What this means"}</span>
      </button>
      {open && (
        <div className="card" style={{ padding: "12px 14px", display: "flex", flexDirection: "column", gap: 8, maxWidth: 820 }}>
          <div className="note">What’s usual for {p.chain.map((c) => c.name).join(" › ")}, and what’s true at {data.account.name}. Selverity uses this to shape your moves. {p.confirmed ? "" : p.confidence !== null ? `Selverity is ${p.confidence}% sure of the vertical.` : ""}</div>
          {p.traits.map((t) => (
            <div key={t.id} style={{ display: "grid", gridTemplateColumns: "120px minmax(0, 1fr) auto", gap: 10, alignItems: "center", borderTop: "1px solid var(--line)", paddingTop: 8, fontSize: 13 }}>
              <span className="note" style={{ fontSize: 12 }}>{KIND[t.kind] ?? t.kind}</span>
              <span>{t.text}<div className="note" style={{ fontSize: 12 }}>{t.evidence}</div></span>
              <span style={{ display: "flex", gap: 6, alignItems: "center", justifyContent: "flex-end", flexWrap: "wrap" }}>
                <span className="pill" style={{ background: TRAIT[t.state]!.bg, color: TRAIT[t.state]!.fg }}>{TRAIT[t.state]!.name}</span>
                {t.state === "different" ? <button className="btn" style={{ padding: "3px 8px", fontSize: 12 }} disabled={mark.isPending} onClick={() => mark.mutate({ tid: t.id, state: "clear" })}>Undo</button>
                  : t.state !== "confirmed" && <button className="btn" style={{ padding: "3px 8px", fontSize: 12 }} disabled={mark.isPending} onClick={() => mark.mutate({ tid: t.id, state: "different" })}>Not true here</button>}
              </span>
            </div>
          ))}
          {isLeader && <Link to={`/admin/personality/${accountId}`} style={{ fontSize: 13, fontWeight: 600 }}>How Selverity sees this account</Link>}
        </div>
      )}
      {p.warnings.map((w, i) => (
        <div key={i} role="note" style={{ display: "flex", gap: 10, alignItems: "flex-start", background: "#fffbeb", border: "1px solid #fde68a", borderRadius: 12, padding: "10px 14px", fontSize: 14, lineHeight: 1.45, maxWidth: 900 }}>
          <span aria-hidden="true" style={{ color: "#92400e", fontWeight: 700 }}>{"◆"}</span>
          <span><b>{w.kind === "timing" ? "Timing" : "Pace"}:</b> {w.text}</span>
        </div>
      ))}
    </div>
  );
}

/** What's missing, made actionable: pick a move, choose who and how, send it from your own mailbox, then log their answer. */
export function AccountMoves({ accountId }: { accountId: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["moves", accountId], queryFn: () => api<MovesData>(`/accounts/${accountId}/moves`) });
  const [sel, setSel] = useState<string | null>(null);
  const [who, setWho] = useState<Record<string, string>>({});
  const [ch, setCh] = useState<Record<string, Channel>>({});
  const [text, setText] = useState<Record<string, string>>({});
  const [slot, setSlot] = useState(0);
  const [reply, setReply] = useState(""); const [from, setFrom] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const set = (d: MovesData) => { qc.setQueryData(["moves", accountId], d); qc.invalidateQueries({ queryKey: ["cockpit", accountId] }); };
  const send = useMutation({
    mutationFn: (b: { moveKey: string; personName: string | null; channel: Channel; askText: string; subject?: string }) =>
      api<{ moves: MovesData; crmTask: { ok: boolean; message: string } | null }>(`/accounts/${accountId}/asks`, { method: "POST", body: JSON.stringify(b) }),
    onSuccess: (r) => set(r.moves),
  });
  const answer = useMutation({ mutationFn: (b: { id: string; text: string; from: string }) => api<MovesData>(`/asks/${b.id}/answer`, { method: "POST", body: JSON.stringify({ text: b.text, from: b.from }) }), onSuccess: (d) => { set(d); setReply(""); } });
  const verify = useMutation({ mutationFn: (id: string) => api<MovesData & { toConfirm?: { dealId: string | null; from: string } }>(`/asks/${id}/verify`, { method: "POST" }), onSuccess: set });
  const reopen = useMutation({ mutationFn: (id: string) => api<MovesData>(`/asks/${id}/reopen`, { method: "POST" }), onSuccess: set });
  const times = useMemo(slots, []);
  // Other parts of the page (Signals check, the chapters) open a move here with ?move=<key>.
  const [params] = useSearchParams();
  const asked = params.get("move");
  useEffect(() => {
    if (!asked) return;
    setSel(asked); setToast(null);
    document.getElementById("whats-missing")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [asked]);
  const d = q.data;
  const cur = d?.moves.find((m) => m.key === sel) ?? d?.moves.find((m) => m.state !== "verified" && !m.sprint) ?? d?.moves[0];
  useEffect(() => { setReply(""); setFrom(cur?.lastAsk?.person ?? cur?.person ?? ""); }, [cur?.key, cur?.lastAsk?.person, cur?.person]);
  if (q.isLoading) return <section className="card"><div className="note">Loading what’s missing…</div></section>;
  if (q.error || !d) return <section className="card"><div className="error">{(q.error as Error)?.message}</div></section>;

  const personName = cur ? who[cur.key] ?? cur.lastAsk?.person ?? cur.person ?? d.people[0]?.name ?? null : null;
  const person = d.people.find((p) => p.name === personName) ?? null;
  const channel: Channel = cur ? ch[cur.key] ?? (cur.lastAsk?.channel as Channel | undefined) ?? cur.channel ?? "email" : "email";
  const askText = cur ? text[cur.key] ?? (cur.ask ?? "").replace(/^[A-Z][a-z]+, /, personName ? `${first(personName)}, ` : "") : "";
  const body = `Hi ${first(personName) || "there"},\n\n${askText.replace(/^[A-Z][a-z]+, /, "").replace(/^./, (c) => c.toUpperCase())}\n\nA one-line answer is perfect.\n\nThanks`;
  const subject = cur?.subject ?? "Quick question";
  const meetTitle = `${d.account.name}: ${cur?.title.replace(/^The /, "").toLowerCase() ?? "follow-up"}`;
  const record = (how: string, c: Channel, open?: string) => {
    if (!cur) return;
    if (open) window.open(open, "_blank", "noopener");
    send.mutate({ moveKey: cur.key, personName, channel: c, askText, subject }, {
      onSuccess: (r) => setToast(r.crmTask ? r.crmTask.message : `${how} Marked as asked. If ${first(personName) || "they"} hasn’t replied in 3 days, Selverity puts a nudge on Today.`),
    });
  };
  const counts = ORDER.map((k) => ({ k, n: d.moves.filter((m) => m.state === k).length + (k === "verified" ? 0 : 0) }));
  const start = times[slot]!, end = new Date(start.getTime() + 30 * 60_000);
  const waiting = d.inFlight.filter((a) => a.status === "asked");
  const answered = d.inFlight.filter((a) => a.status === "answered");

  return (
    <section id="whats-missing" className="card" style={{ display: "flex", flexDirection: "column", gap: 14, scrollMarginTop: 16 }}>
      <div className="card-head" style={{ marginBottom: 0, flexWrap: "wrap", gap: 8 }}>
        <h2>What’s missing</h2>
        <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", fontSize: 13 }}>
          {counts.filter((c) => c.k !== "verified").map((c) => <span key={c.k} style={{ display: "flex", gap: 5, alignItems: "center" }}><span aria-hidden="true" style={{ width: 9, height: 9, borderRadius: 3, background: STATE[c.k]!.fg }} /><b>{c.n}</b> {STATE[c.k]!.name.toLowerCase()}</span>)}
          <span className="worth">+{d.available} proof available</span>
        </div>
      </div>
      {toast && (
        <div role="status" style={{ display: "flex", gap: 10, alignItems: "center", background: "#ccfbf1", color: "#0f766e", border: "1px solid #99f6e4", borderRadius: 10, padding: "8px 12px", fontSize: 14, fontWeight: 600 }}>
          <span aria-hidden="true">{"✓"}</span><span style={{ flex: 1 }}>{toast}</span><button className="btn" style={{ padding: "3px 10px" }} onClick={() => setToast(null)}>OK</button>
        </div>
      )}
      {d.moves.length === 0 ? <div className="empty">Nothing missing. Every part of the story is in the buyer’s words.</div> : (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 16, alignItems: "flex-start" }}>
          <div style={{ flex: "1 1 300px", maxWidth: 400, display: "flex", flexDirection: "column", gap: 8 }}>
            {d.moves.map((m) => <MoveCard key={m.key} m={m} on={m.key === cur?.key} pick={() => { setSel(m.key); setToast(null); }} />)}
          </div>
          {cur && (
            <div style={{ flex: "999 1 460px", minWidth: 0, display: "flex", flexDirection: "column", gap: 16, border: "1px solid #afc5e0", borderRadius: 14, padding: "16px 18px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "flex-start", flexWrap: "wrap" }}>
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  <span className="lbl">{cur.chapter}{cur.stake ? ` · ${cur.stake}` : ""}</span>
                  <div style={{ fontFamily: "var(--display)", fontSize: 21, fontWeight: 600 }}>{cur.title}</div>
                  {cur.why && <div className="note" style={{ fontSize: 14, maxWidth: 600 }}>{cur.why}</div>}
                </div>
                <span className="pill" style={{ background: STATE[cur.state]!.bg, color: STATE[cur.state]!.fg }}>{STATE[cur.state]!.name}</span>
              </div>

              {cur.sprint ? (
                <div style={{ background: "#f4f7fb", borderRadius: 12, padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
                  <div style={{ fontSize: 15, lineHeight: 1.5 }}>{cur.stake}. The fastest way in is a <b>Signal Sprint</b> that starts with this account and its unopened business units.</div>
                  <Link to={`/build-block?account=${accountId}`} className="btn primary" style={{ alignSelf: "flex-start" }}>Start a Signal Sprint here</Link>
                </div>
              ) : (
                <>
                  <Step n={1} done={false} title="Who to ask">
                    {d.people.length === 0 ? <div className="note">No buying group mapped yet. <Link to={`/accounts/${accountId}/edit`}>Add people to the plan</Link>.</div> : (
                      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                        {d.people.map((p) => (
                          <button key={p.name} onClick={() => setWho({ ...who, [cur.key]: p.name })} aria-pressed={p.name === personName}
                            style={{ font: "inherit", display: "flex", gap: 8, alignItems: "center", textAlign: "left", padding: "6px 10px", borderRadius: 10, cursor: "pointer", minHeight: 44,
                              border: p.name === personName ? "2px solid var(--accent)" : "1px solid var(--line)", background: p.name === personName ? "#f4f7fb" : "#fff" }}>
                            <span style={{ display: "flex", flexDirection: "column" }}><b style={{ fontSize: 13 }}>{p.name}</b><span className="note" style={{ fontSize: 12 }}>{p.title ?? ""}{p.contacted ? "" : " · not met"}</span></span>
                            {p.name === cur.person && <span className="pill verified" style={{ fontSize: 11, padding: "2px 7px" }}>Best fit</span>}
                          </button>
                        ))}
                      </div>
                    )}
                  </Step>
                  <Step n={2} done={false} title="The ask, in their language" aside="Drafted by Selverity · edit freely">
                    {cur.usual && <div style={{ fontSize: 13, color: "var(--accent-ink)", fontWeight: 600 }}>{"◆"} {cur.usual}</div>}
                    <textarea aria-label="The ask" rows={3} value={askText} onChange={(e) => setText({ ...text, [cur.key]: e.target.value })}
                      style={{ font: "inherit", fontSize: 14, border: "1px solid #cbd5e1", borderRadius: 10, padding: "10px 12px", width: "100%", boxSizing: "border-box", resize: "vertical" }} />
                  </Step>
                  <Step n={3} done={cur.state !== "not"} title="How to ask">
                    <div role="tablist" aria-label="Channel" style={{ display: "flex", gap: 6, background: "#f1f5f9", padding: 4, borderRadius: 12 }}>
                      {CHANNELS.map((c) => (
                        <button key={c.id} role="tab" aria-selected={c.id === channel} onClick={() => setCh({ ...ch, [cur.key]: c.id })}
                          style={{ font: "inherit", fontSize: 13, fontWeight: 600, flex: "1 1 0", display: "flex", flexDirection: "column", alignItems: "center", gap: 2, padding: "7px 4px", border: 0, borderRadius: 10, cursor: "pointer", minHeight: 50,
                            background: c.id === channel ? "#fff" : "transparent", color: c.id === channel ? "var(--ink)" : "var(--muted)", boxShadow: c.id === channel ? "0 1px 2px rgba(0,0,0,.08)" : "none" }}>
                          <span aria-hidden="true" style={{ fontSize: 17 }}>{c.icon}</span><span>{c.name}</span>
                          {c.id === cur.channel && <span style={{ fontSize: 10, fontWeight: 700, color: "var(--green)" }}>SUGGESTED</span>}
                        </button>
                      ))}
                    </div>
                    {channel === "email" && (
                      <>
                        <div style={{ border: "1px solid var(--line)", borderRadius: 12, overflow: "hidden" }}>
                          <div style={{ padding: "8px 12px", borderBottom: "1px solid var(--line)", fontSize: 13, display: "grid", gridTemplateColumns: "60px 1fr", gap: 4 }}>
                            <span className="note">To</span><b>{personName ?? "—"}{person?.email ? ` <${person.email}>` : ""}</b><span className="note">Subject</span><b>{subject}</b>
                          </div>
                          <div style={{ padding: "10px 12px", fontSize: 14, lineHeight: 1.55, whiteSpace: "pre-line" }}>{body}</div>
                        </div>
                        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                          <button className="btn primary" disabled={send.isPending} onClick={() => record("Opened in Gmail.", "email", `https://mail.google.com/mail/?view=cm&fs=1&to=${enc(person?.email ?? "")}&su=${enc(subject)}&body=${enc(body)}`)}>Open in Gmail</button>
                          <button className="btn" disabled={send.isPending} onClick={() => record("Opened in Outlook.", "email", `https://outlook.office.com/mail/deeplink/compose?to=${enc(person?.email ?? "")}&subject=${enc(subject)}&body=${enc(body)}`)}>Open in Outlook</button>
                          <button className="btn" disabled={send.isPending} onClick={() => { void navigator.clipboard?.writeText(body); record("Email copied.", "email"); }}>Copy</button>
                        </div>
                      </>
                    )}
                    {channel === "meeting" && (
                      <>
                        <div style={{ border: "1px solid var(--line)", borderRadius: 12, padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
                          <b style={{ fontSize: 14 }}>{meetTitle}</b>
                          <div className="note">30 minutes · suggested times (check your calendar before you send)</div>
                          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                            {times.map((t, i) => <button key={i} className="btn" aria-pressed={i === slot} onClick={() => setSlot(i)} style={{ padding: "5px 10px", fontSize: 13, ...(i === slot ? { border: "2px solid var(--accent)", background: "#f4f7fb" } : {}) }}>
                              {t.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })} · {t.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}</button>)}
                          </div>
                          <div style={{ fontSize: 13, lineHeight: 1.55, background: "#f8fafc", borderRadius: 8, padding: "8px 10px", whiteSpace: "pre-line" }}>{`Agenda\n1. Where things stand on our side (5 min)\n2. ${askText} (15 min)\n3. Agree the next two dates (10 min)`}</div>
                        </div>
                        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                          <button className="btn primary" disabled={send.isPending} onClick={() => record("Invite opened in Google Calendar.", "meeting",
                            `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${enc(meetTitle)}&dates=${gcal(start)}/${gcal(end)}&details=${enc(askText)}${person?.email ? `&add=${enc(person.email)}` : ""}`)}>Google Calendar</button>
                          <button className="btn" disabled={send.isPending} onClick={() => record("Invite opened in Outlook.", "meeting",
                            `https://outlook.office.com/calendar/0/deeplink/compose?subject=${enc(meetTitle)}&body=${enc(askText)}&startdt=${enc(start.toISOString())}&enddt=${enc(end.toISOString())}${person?.email ? `&to=${enc(person.email)}` : ""}`)}>Outlook</button>
                          <button className="btn" disabled={send.isPending} onClick={() => { downloadIcs(meetTitle, askText, start, person?.email ?? null); record("Invite downloaded.", "meeting"); }}>Download invite</button>
                        </div>
                      </>
                    )}
                    {channel === "call" && (
                      <>
                        <div style={{ border: "1px solid var(--line)", borderRadius: 12, padding: 12, fontSize: 14 }}>
                          {d.nextCall ? <><b>{d.nextCall.subject ?? "Your next call"}</b><div className="note">{new Date(d.nextCall.at).toLocaleString(undefined, { weekday: "long", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}. The question goes at the top of your notes for it.</div></>
                            : <div className="note">No call with {d.account.name} is booked yet. Selverity keeps this as an open ask, so it’s in front of you on your next call.</div>}
                        </div>
                        <button className="btn primary" style={{ alignSelf: "flex-start" }} disabled={send.isPending} onClick={() => record(d.nextCall ? "Added to your next call." : "Saved for your next call.", "call")}>{d.nextCall ? "Add to that call" : "Ask on my next call"}</button>
                      </>
                    )}
                    {channel === "task" && (
                      <>
                        <div style={{ border: "1px solid var(--line)", borderRadius: 12, padding: 12, fontSize: 14, display: "grid", gridTemplateColumns: "80px 1fr", gap: 6 }}>
                          <span className="note">Task</span><b>Ask {first(personName) || "the buyer"}: {cur.title}</b>
                          <span className="note">Due</span><span>Tomorrow</span>
                          <span className="note">Linked to</span><span>{d.deal ? d.deal.name : d.account.name}</span>
                        </div>
                        {!d.hubspot && <div className="note">HubSpot isn’t connected for this deal, so Selverity keeps it as a task here.</div>}
                        <button className="btn primary" style={{ alignSelf: "flex-start" }} disabled={send.isPending} onClick={() => record("Task saved.", "task")}>{d.hubspot ? "Create HubSpot task" : "Save the task"}</button>
                      </>
                    )}
                    {send.error && <div className="error">{(send.error as Error).message}</div>}
                  </Step>
                  <Step n={4} done={cur.state === "verified"} title="When they answer">
                    {cur.state === "answered" && cur.lastAsk ? (
                      <>
                        <div style={{ background: "#fffbeb", borderLeft: "3px solid #d97706", borderRadius: 8, padding: "10px 12px", fontSize: 14, lineHeight: 1.5 }}>
                          {"“"}{cur.lastAsk.answer}{"”"}<div style={{ fontSize: 12, color: "#92400e", marginTop: 4 }}>{cur.lastAsk.answerFrom}{cur.lastAsk.answeredAt ? `, ${ago(cur.lastAsk.answeredAt)}` : ""}</div>
                        </div>
                        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                          <button className="btn" style={{ background: "var(--green)", borderColor: "var(--green)", color: "#fff" }} disabled={verify.isPending}
                            onClick={() => verify.mutate(cur.lastAsk!.id, { onSuccess: (r) => setToast(r.toConfirm ? `Saved as “To confirm”. Selverity has no email or call from ${r.toConfirm.from} with these words yet.` : `${cur.title}: counted, in ${cur.lastAsk!.answerFrom}’s words.`) })}>{cur.lastAsk.toConfirm ? "Check again" : "Count their reply"}</button>
                          {(cur.lastAsk.dealId ?? d.deal?.id) && <Link className="btn" to={`/deals/${cur.lastAsk.dealId ?? d.deal!.id}`}>Ask {first(cur.lastAsk.answerFrom) || "them"} to confirm it</Link>}
                          <button className="btn" disabled={reopen.isPending} onClick={() => reopen.mutate(cur.lastAsk!.id)}>Not quite, ask again</button>
                        </div>
                        <div className="note">It counts once these words are in one of their emails or calls, or they confirm them on a Buyer Confirm link.</div>
                        {verify.error && <div className="error">{(verify.error as Error).message}</div>}
                      </>
                    ) : cur.state === "asked" && cur.lastAsk ? (
                      <>
                        <div className="note">Asked {first(cur.lastAsk.person) || "them"} by {cur.lastAsk.channel === "call" ? "call" : cur.lastAsk.channel} {ago(cur.lastAsk.askedAt)}. Paste their reply, or what they said on a call, word for word.</div>
                        <textarea aria-label="Their reply" rows={2} value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Their words, as they said them"
                          style={{ font: "inherit", fontSize: 14, border: "1px solid #cbd5e1", borderRadius: 10, padding: "8px 12px", width: "100%", boxSizing: "border-box" }} />
                        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                          <label className="note" htmlFor="ans-from">From</label>
                          <select id="ans-from" value={from} onChange={(e) => setFrom(e.target.value)} style={{ font: "inherit", fontSize: 14, padding: "6px 8px", borderRadius: 8, border: "1px solid #cbd5e1" }}>
                            {d.people.map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}
                          </select>
                          <button className="btn primary" disabled={answer.isPending || reply.trim().length < 2 || !from} onClick={() => answer.mutate({ id: cur.lastAsk!.id, text: reply, from })}>Log their answer</button>
                        </div>
                        {answer.error && <div className="error">{(answer.error as Error).message}</div>}
                      </>
                    ) : <div className="note">Once you’ve asked, paste their reply here. It adds proof once it’s in one of their emails or calls, or they confirm it on a link.</div>}
                  </Step>
                </>
              )}
            </div>
          )}
        </div>
      )}
      {(waiting.length > 0 || answered.length > 0) && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8, borderTop: "1px solid var(--line)", paddingTop: 12 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}><span className="lbl">Asks in flight</span><span className="note">No reply in 3 days? The nudge goes on Today.</span></div>
          {[...waiting, ...answered].map((a) => <InFlight key={a.id} a={a} title={d.moves.find((m) => m.key === a.moveKey)?.title ?? a.text} email={d.people.find((p) => p.name === a.person)?.email ?? null} pick={() => setSel(a.moveKey)} />)}
        </div>
      )}
    </section>
  );
}

function Step({ n, title, aside, done, children }: { n: number; title: string; aside?: string; done: boolean; children: React.ReactNode }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "28px minmax(0, 1fr)", gap: 12 }}>
      <span aria-hidden="true" style={{ width: 28, height: 28, borderRadius: 999, background: done ? "var(--green)" : "var(--accent)", color: "#fff", fontSize: 13, fontWeight: 700, display: "flex", alignItems: "center", justifyContent: "center" }}>{done ? "✓" : n}</span>
      <div style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 0 }}>
        <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}><b style={{ fontSize: 15 }}>{title}</b>{aside && <span className="note" style={{ fontSize: 12 }}>{aside}</span>}</div>
        {children}
      </div>
    </div>
  );
}

function MoveCard({ m, on, pick }: { m: MoveItem; on: boolean; pick: () => void }) {
  const idx = ORDER.indexOf(m.state);
  return (
    <button onClick={pick} aria-pressed={on} style={{ font: "inherit", color: "inherit", textAlign: "left", display: "flex", flexDirection: "column", gap: 8, width: "100%", padding: "11px 13px", borderRadius: 12, cursor: "pointer",
      background: "#fff", border: on ? "2px solid var(--accent)" : `1px solid ${m.atRisk ? "#fecaca" : "var(--line)"}`, boxShadow: on ? "0 2px 10px rgba(15,42,74,.12)" : "none" }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "flex-start" }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          <span className="lbl" style={{ fontSize: 10.5 }}>{m.chapter}{m.atRisk ? " · at risk" : ""}</span>
          <b style={{ fontSize: 15, lineHeight: 1.3 }}>{m.title}</b>
          {m.usual && <span style={{ fontSize: 12, color: "var(--accent-ink)", fontWeight: 600, lineHeight: 1.35 }}>{"◆"} {m.source === "trait" ? "From the account’s profile" : m.usual.split(":")[0]}</span>}
        </div>
        {m.gain !== null ? <span className="pill commit" style={{ fontSize: 11 }}>+{m.gain} proof</span>
          : <span className="pill" style={{ fontSize: 11, background: "#f4f7fb", color: "var(--accent-ink)" }}>{m.source === "signal" ? "Signal" : "Usual"}</span>}
      </div>
      {!m.sprint && (
        <div style={{ display: "flex", alignItems: "center", gap: 4 }} aria-label={`Status: ${STATE[m.state]!.name}`}>
          {STEPS.map((s, i) => (
            <span key={s} style={{ display: "flex", alignItems: "center", gap: 4, flex: i === 3 ? "0 0 auto" : 1 }}>
              <span style={{ width: 9, height: 9, borderRadius: 999, flex: "none", background: i < idx ? "var(--green)" : i === idx ? STATE[m.state]!.fg : "#cbd5e1" }} />
              <span style={{ fontSize: 11, whiteSpace: "nowrap", color: i === idx ? "var(--ink)" : "#94a3b8", fontWeight: i === idx ? 700 : 500 }}>{s}</span>
              {i < 3 && <span style={{ flex: 1, height: 2, minWidth: 6, background: i < idx ? "var(--green)" : "var(--line)" }} />}
            </span>
          ))}
        </div>
      )}
      <span className="note" style={{ fontSize: 13, color: m.state === "asked" ? "#92400e" : undefined }}>
        {m.sprint ? "Start a Signal Sprint on this account" : m.state === "not" ? `Suggested: ${m.channel === "meeting" ? "a short meeting" : m.channel === "call" ? "your next call" : "an email"}${m.person ? ` with ${first(m.person)}` : ""}`
          : m.state === "asked" && m.lastAsk ? `Asked ${first(m.lastAsk.person) || "them"} ${ago(m.lastAsk.askedAt)}. Waiting for a reply.`
          : m.state === "answered" && m.lastAsk ? `${first(m.lastAsk.answerFrom)} answered. Still to confirm.` : ""}
      </span>
    </button>
  );
}

function InFlight({ a, title, email, pick }: { a: AskView; title: string; email: string | null; pick: () => void }) {
  const days = Math.floor((Date.now() - new Date(a.askedAt).getTime()) / 86_400_000);
  const nudge = `Hi ${first(a.person)},\n\nJust floating this back up: ${a.text.replace(/^[A-Z][a-z]+, /, "")}\n\nThanks`;
  return (
    <div style={{ display: "grid", gridTemplateColumns: "24px minmax(0, 1fr) auto", gap: 10, alignItems: "center" }}>
      <span aria-hidden="true" style={{ fontSize: 16 }}>{a.status === "answered" ? "💬" : "⏳"}</span>
      <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
        <b style={{ fontSize: 14 }}>{title}</b>
        <span style={{ fontSize: 13, color: a.status === "answered" ? "var(--accent-ink)" : "#92400e" }}>
          {a.status === "answered" ? `“${a.answer}” — ${a.answerFrom}` : `Asked ${first(a.person) || "them"} by ${a.channel === "call" ? "call" : a.channel} ${ago(a.askedAt)}${a.askedBy ? ` (${first(a.askedBy)})` : ""}.`}
        </span>
      </div>
      {a.status === "asked" && days >= 3
        ? <a className="btn" style={{ padding: "5px 10px", fontSize: 13 }} target="_blank" rel="noopener" href={`https://mail.google.com/mail/?view=cm&fs=1&to=${enc(email ?? "")}&su=${enc("Following up")}&body=${enc(nudge)}`}>Send the nudge</a>
        : <button className="btn" style={{ padding: "5px 10px", fontSize: 13 }} onClick={pick}>{a.status === "answered" ? "Check it" : "Log their answer"}</button>}
    </div>
  );
}
