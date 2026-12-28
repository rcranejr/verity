import { useEffect, useState } from "react";
import { AGREED_HEADINGS, agreedHeading } from "@verity/core";

type Item = { id: string; questionKey: string | null; statement: string; kind: "claim" | "agreed" | "question"; agreedBy: string | null; answer: "confirmed" | "corrected" | null; correction: string | null };
type Data = {
  buyer: { name: string; title: string | null }; rep: { name: string }; company: string; logo: string | null; color: string;
  accountName: string | null; intro: string | null; expired: boolean; completedAt: string | null; items: Item[];
  /** Set when answers need a code from the buyer's inbox, unless the link came from there. */
  needsCode: boolean; sentTo: string | null;
  /** The colleague who passed this on, and who this person passed it to. */
  passedBy: string | null; passedTo: string[]; promises: Promised[];
};
type Promised = { id: string; text: string; due: string; who: string; side: "buyer" | "seller"; kept: boolean; yours: boolean };
type Draft = { answer: "confirmed" | "corrected" | null; correction: string };

/** The order the page reads in, by topic, whatever order the lines were added. */
const place = (i: Item) => { const n = AGREED_HEADINGS.findIndex(([k]) => k === i.questionKey); return n < 0 ? 99 : n; };

/**
 * "What we agreed", the page both sides work from. No sign-in. What the buyer already said is there to see and put right,
 * what we heard is there to confirm, and what nobody has said yet is a question they can answer in their own words.
 */
export function BuyerConfirm({ token }: { token: string }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Record<string, Draft>>({});
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState(false);
  const [key, setKey] = useState<string | null>(() => /^#k=([0-9a-f]{64})$/.exec(window.location.hash)?.[1] ?? null);
  const [code, setCode] = useState<string | null>(null);   // null until a code has been asked for
  const [noCode, setNoCode] = useState(false);   // the code couldn't be emailed, so answers go without it, still to confirm
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    fetch(`/api/c/${token}`).then(async (r) => { if (!r.ok) throw new Error("This link isn't valid."); return r.json(); })
      .then((d: Data) => { setData(d); document.title = `What we agreed · ${d.company}`;
        // Answering from a line in the email picks that answer here. Nothing is sent until they press Send.
        const q = new URLSearchParams(window.location.search), id = q.get("i"), a = q.get("a");
        if (id && (a === "yes" || a === "no") && d.items.some((i) => i.id === id && i.kind === "claim" && !i.answer)) setDraft({ [id]: { answer: a === "yes" ? "confirmed" : "corrected", correction: "" } });
      }).catch((e) => setError(e.message));
  }, [token]);

  // A visit from their own mailbox tells the rep the page is being used. A link opened by anyone else doesn't count.
  const loaded = !!data && !data.expired;
  useEffect(() => { if (loaded && key) void fetch(`/api/c/${token}/seen`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key }) }).catch(() => {}); }, [loaded, key, token]);

  if (error) return <div className="buyer"><div className="wrap" style={{ maxWidth: 680 }}><div className="card empty">{error}</div></div></div>;
  if (!data) return <div className="buyer"><div className="wrap"><div className="card empty">Loading…</div></div></div>;
  const items = [...data.items].sort((a, b) => place(a) - place(b));
  const open = items.filter((i) => !i.answer), asks = open.filter((i) => i.kind !== "agreed");
  const set = (id: string, d: Partial<Draft>) => setDraft((x) => ({ ...x, [id]: { answer: null, correction: "", ...x[id], ...d } }));
  const ready = open.filter((i) => draft[i.id]?.answer === "confirmed" || (draft[i.id]?.answer === "corrected" && (draft[i.id]?.correction.trim().length ?? 0) >= 2));
  const settledAsks = ready.filter((i) => i.kind !== "agreed").length;
  const first = data.buyer.name.split(" ")[0];
  const repFirst = data.rep.name.split(" ")[0]!;

  const post = async (path: string, body: object) => {
    const r = await fetch(`/api/c/${token}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { ok: r.ok, status: r.status, body: await r.json().catch(() => ({})) as { key?: string; error?: string } };
  };
  const sendCode = async () => {
    setSending(true); setProblem(null);
    const r = await post("/code", {});
    setSending(false);
    if (r.status === 502 || r.status === 503) { setNoCode(true); setCode(null); return; }
    if (r.ok || r.status === 429) setCode((c) => c ?? "");
    if (!r.ok) setProblem(r.body.error ?? "The code couldn't be sent.");
  };
  const submit = async () => {
    setProblem(null);
    let proof = key;
    if (data.needsCode && !proof && !noCode) {
      if (code === null) return sendCode();
      setSending(true);
      const c = await post("/check", { code: code.trim() });
      if (!c.ok || !c.body.key) { setSending(false); setProblem(c.body.error ?? "That code didn't work."); return; }
      proof = c.body.key; setKey(proof);
    }
    setSending(true);
    const answers = ready.map((i) => ({ id: i.id, answer: draft[i.id]!.answer, correction: draft[i.id]!.answer === "corrected" ? draft[i.id]!.correction.trim() : null }));
    const r = await post("", { answers, note: note.trim() || null, key: proof });
    setSending(false);
    if (!r.ok) { setError("This link has expired. Ask " + repFirst + " for a new one."); return; }
    setDone(true);
  };

  const header = (
    <div className="confirm-head" style={{ borderTop: `4px solid ${data.color}` }}>
      {data.logo ? <img src={data.logo} alt={data.company} style={{ maxHeight: 36, maxWidth: 180 }} /> : <b style={{ fontSize: 18 }}>{data.company}</b>}
      <span className="note">From {data.rep.name}</span>
    </div>
  );

  const plan = data.promises.length > 0 && !data.expired && <WhoDoesWhat token={token} mailKey={key} list={data.promises} />;

  if (done || (asks.length === 0 && items.length > 0)) {
    return (
      <div className="buyer"><div className="wrap" style={{ maxWidth: 680 }}>
        <section className="card confirm">
          {header}
          <h1 style={{ marginTop: 8 }}>Thank you, {first}.</h1>
          <p style={{ fontSize: 16, lineHeight: 1.6 }}>{repFirst} has your answers. Where something was off, they'll work from your version from now on.</p>
          {key && !data.expired && <PassOn token={token} mailKey={key} rep={repFirst} already={data.passedTo} />}
        </section>
        {plan}
      </div></div>
    );
  }
  if (data.expired) return <div className="buyer"><div className="wrap" style={{ maxWidth: 680 }}><section className="card confirm">{header}<p>This link has expired. Ask {repFirst} for a new one.</p></section></div></div>;

  return (
    <div className="buyer"><div className="wrap" style={{ maxWidth: 680 }}>
      <section className="card confirm">
        {header}
        <h1 style={{ marginTop: 8 }}>{data.passedBy ? `${first}, is this right from where you sit?` : `${first}, here's what we agreed`}</h1>
        <p style={{ fontSize: 16, lineHeight: 1.6, margin: 0 }}>
          {data.intro || (data.passedBy ? `${data.passedBy} passed this to you. It's what they agreed with ${repFirst}${data.accountName ? ` about ${data.accountName}` : ""}. Confirm it, or put it right in your own words.` : `Here's what ${repFirst} took away from your conversations${data.accountName ? ` about ${data.accountName}` : ""}. A quick yes, or a correction in your own words, makes sure everyone on both sides works from the same facts.`)}
        </p>
        <div className="note">Takes about a minute. No sign-in.{data.needsCode && !key ? ` We'll send a code to ${data.sentTo} so your answers count as yours.` : ""}</div>
      </section>

      {items.map((i, n) => {
        const d = draft[i.id], head = agreedHeading(i.questionKey), settled = !!i.answer || i.kind === "agreed";
        const tone = i.kind === "question" ? (d?.correction.trim() ? " confirmed" : "") : d?.answer ? ` ${d.answer}` : "";
        return (
          <section key={i.id} className={`card confirm-item${tone}`} aria-label={head}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "baseline" }}>
              {n === 0 || agreedHeading(items[n - 1]!.questionKey) !== head ? <h2>{head}</h2> : <span />}
              {settled && d?.answer !== "corrected" && <span className="agreed-mark">✓ {i.answer ? "Answered" : "Agreed"}</span>}
            </div>
            <div style={{ fontSize: 17, lineHeight: 1.5 }}>{i.answer === "corrected" ? i.correction : i.statement}</div>
            {i.agreedBy && !i.answer && <div className="note">{i.agreedBy} agreed to this.</div>}
            {i.kind === "question" && !i.answer && (
              <textarea rows={2} value={d?.correction ?? ""} onChange={(e) => set(i.id, { answer: "corrected", correction: e.target.value })} maxLength={1000} aria-label={i.statement} placeholder="In your own words (optional)" />
            )}
            {i.kind === "agreed" && !i.answer && (d?.answer === "corrected"
              ? <button className="btn link" onClick={() => set(i.id, { answer: null, correction: "" })}>It's right after all</button>
              : <button className="btn link" onClick={() => set(i.id, { answer: "corrected" })}>Not right any more?</button>)}
            {i.kind === "claim" && !i.answer && (
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button className={`btn${d?.answer === "confirmed" ? " primary" : ""}`} aria-pressed={d?.answer === "confirmed"} onClick={() => set(i.id, { answer: "confirmed" })}>That's right</button>
                <button className={`btn${d?.answer === "corrected" ? " primary" : ""}`} aria-pressed={d?.answer === "corrected"} onClick={() => set(i.id, { answer: "corrected" })}>Not quite</button>
              </div>
            )}
            {i.kind !== "question" && !i.answer && d?.answer === "corrected" && (
              <textarea rows={3} autoFocus value={d.correction} onChange={(e) => set(i.id, { correction: e.target.value })} maxLength={1000}
                aria-label="What's accurate" placeholder="What's accurate? Your words go to the team as written." />
            )}
          </section>
        );
      })}

      {plan}

      <section className="card confirm">
        <label className="lbl" htmlFor="confirm-note">Anything else {repFirst} should know? (optional)</label>
        <textarea id="confirm-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} />
        {code !== null && !key && (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <label className="lbl" htmlFor="confirm-code">Enter the 6-digit code we sent to {data.sentTo}</label>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <input id="confirm-code" autoFocus inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} style={{ width: 140, letterSpacing: 4 }} />
              <button className="btn" disabled={sending} onClick={sendCode}>Send a new code</button>
            </div>
          </div>
        )}
        {noCode && !key && <div className="note" role="status">We couldn't send a code to {data.sentTo}. You can still send your answers, and {repFirst} will check them with you.</div>}
        {problem && <div className="error" role="alert">{problem}</div>}
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <span className="note">{settledAsks} of {asks.length} answered{settledAsks < asks.length ? ". You can send what you have." : ""}</span>
          <button className="btn primary" disabled={!ready.length || sending || (data.needsCode && !key && code !== null && code.length !== 6)} onClick={submit} style={{ background: data.color, borderColor: data.color }}>{sending ? "Sending…" : data.needsCode && !key && !noCode && code === null ? "Send me a code" : `Send to ${repFirst}`}</button>
        </div>
        <div className="note">Your answers are saved with your name and today's date and shared with {data.company}'s team working with you.</div>
      </section>
    </div></div>
  );
}

/** What each side said they'd do. The buyer can mark their own done or give it a new date, from their own mailbox. */
function WhoDoesWhat({ token, mailKey, list }: { token: string; mailKey: string | null; list: Promised[] }) {
  const [now, setNow] = useState(list);
  const [moving, setMoving] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const change = async (id: string, due: string | null) => {
    setProblem(null);
    const r = await fetch(`/api/c/${token}/promise`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: mailKey, id, due }) }).catch(() => null);
    if (!r?.ok) { setProblem(((await r?.json().catch(() => null)) as { error?: string } | null)?.error ?? "That couldn't be saved. Try again."); return; }
    setNow((x) => x.map((p) => (p.id === id ? { ...p, ...(due ? { due } : { kept: true }) } : p))); setMoving(null);
  };
  return (
    <section className="card confirm" aria-label="Who's doing what">
      <h2>Who&rsquo;s doing what</h2>
      {now.map((p) => (
        <div key={p.id} className="paper">
          <div style={{ flex: "1 1 220px", minWidth: 0 }}><b>{p.yours ? "You" : p.who}</b>: {p.text}<div className="note">By {new Date(`${p.due}T12:00:00`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}</div></div>
          {p.kept ? <span className="agreed-mark">✓ Done</span> : p.yours && mailKey && (moving === p.id
            ? <input type="date" autoFocus aria-label="New date" min={new Date().toLocaleDateString("en-CA")} defaultValue={p.due} onChange={(e) => { if (e.target.value) void change(p.id, e.target.value); }} />
            : <div style={{ display: "flex", gap: 6 }}><button className="btn" onClick={() => void change(p.id, null)}>Done</button><button className="btn" onClick={() => setMoving(p.id)}>Change the date</button></div>)}
        </div>
      ))}
      {problem && <div className="error" role="alert">{problem}</div>}
    </section>
  );
}

/** Send the page to a colleague at the same company, who answers for themselves. */
function PassOn({ token, mailKey, rep, already }: { token: string; mailKey: string; rep: string; already: string[] }) {
  const [f, setF] = useState({ name: "", title: "", email: "" });
  const [sent, setSent] = useState(already);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const send = async () => {
    setBusy(true); setProblem(null);
    const r = await fetch(`/api/c/${token}/pass`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...f, title: f.title.trim() || null, email: f.email.trim(), key: mailKey }) }).catch(() => null);
    const b = await r?.json().catch(() => ({})) as { error?: string } | undefined;
    setBusy(false);
    if (!r?.ok) { setProblem(b?.error ?? "That couldn't be sent. Try again."); return; }
    setSent((x) => [...x, f.name.trim()]); setF({ name: "", title: "", email: "" });
  };
  return (
    <form style={{ borderTop: "1px solid var(--line)", paddingTop: 14, display: "flex", flexDirection: "column", gap: 8 }} onSubmit={(e) => { e.preventDefault(); void send(); }}>
      <h2>Does someone else need to agree?</h2>
      <div className="note">We'll email them this page so they can answer for themselves. {rep} will see that you passed it on.</div>
      {sent.length > 0 && <div role="status" style={{ fontSize: 14 }}>Sent to {sent.join(", ")}.</div>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Their name" aria-label="Colleague's name" maxLength={120} style={{ flex: "1 1 160px", minWidth: 0 }} />
        <input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="Title (optional)" aria-label="Colleague's title" maxLength={120} style={{ flex: "1 1 160px", minWidth: 0 }} />
        <input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} placeholder="Work email" aria-label="Colleague's work email" maxLength={200} style={{ flex: "1 1 200px", minWidth: 0 }} />
      </div>
      {problem && <div className="error" role="alert">{problem}</div>}
      <button className="btn" style={{ alignSelf: "flex-start" }} disabled={busy || !f.name.trim() || !f.email.includes("@")}>{busy ? "Sending…" : "Send it to them"}</button>
    </form>
  );
}
