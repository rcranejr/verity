import { useEffect, useState } from "react";

type Item = { id: string; questionKey: string; statement: string; answer: "confirmed" | "corrected" | null; correction: string | null };
type Data = {
  buyer: { name: string; title: string | null }; rep: { name: string }; company: string; logo: string | null; color: string;
  accountName: string | null; intro: string | null; expired: boolean; completedAt: string | null; items: Item[];
  /** Set when answers need a code from the buyer's inbox, unless the link came from there. */
  needsCode: boolean; sentTo: string | null;
};
type Draft = { answer: "confirmed" | "corrected" | null; correction: string };

/** The buyer's Buyer Confirm page. No sign-in. Each line is confirmed or put right in their own words. */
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
      .then((d: Data) => { setData(d); document.title = `Did we get it right? · ${d.company}`; }).catch((e) => setError(e.message));
  }, [token]);

  if (error) return <div className="buyer"><div className="wrap" style={{ maxWidth: 680 }}><div className="card empty">{error}</div></div></div>;
  if (!data) return <div className="buyer"><div className="wrap"><div className="card empty">Loading…</div></div></div>;
  const open = data.items.filter((i) => !i.answer);
  const set = (id: string, d: Partial<Draft>) => setDraft((x) => ({ ...x, [id]: { answer: null, correction: "", ...x[id], ...d } }));
  const ready = open.filter((i) => draft[i.id]?.answer === "confirmed" || (draft[i.id]?.answer === "corrected" && (draft[i.id]?.correction.trim().length ?? 0) >= 2));
  const first = data.buyer.name.split(" ")[0];
  const repFirst = data.rep.name.split(" ")[0];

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

  if (done || (open.length === 0 && data.items.length > 0)) {
    return (
      <div className="buyer"><div className="wrap" style={{ maxWidth: 680 }}>
        <section className="card confirm">
          {header}
          <h1 style={{ marginTop: 8 }}>Thank you, {first}.</h1>
          <p style={{ fontSize: 16, lineHeight: 1.6 }}>{repFirst} has your answers. Where something was off, they'll work from your version from now on.</p>
        </section>
      </div></div>
    );
  }
  if (data.expired) return <div className="buyer"><div className="wrap" style={{ maxWidth: 680 }}><section className="card confirm">{header}<p>This link has expired. Ask {repFirst} for a new one.</p></section></div></div>;

  return (
    <div className="buyer"><div className="wrap" style={{ maxWidth: 680 }}>
      <section className="card confirm">
        {header}
        <h1 style={{ marginTop: 8 }}>{first}, did we get this right?</h1>
        <p style={{ fontSize: 16, lineHeight: 1.6, margin: 0 }}>
          {data.intro || `Here's what ${repFirst} took away from your conversations${data.accountName ? ` about ${data.accountName}` : ""}. A quick yes, or a correction in your own words, makes sure everyone on both sides works from the same facts.`}
        </p>
        <div className="note">Takes about a minute. No sign-in.{data.needsCode && !key ? ` We'll send a code to ${data.sentTo} so your answers count as yours.` : ""}</div>
      </section>

      {open.map((i, n) => {
        const d = draft[i.id];
        return (
          <section key={i.id} className={`card confirm-item${d?.answer ? ` ${d.answer}` : ""}`}>
            <div className="lbl">{n + 1} of {open.length}</div>
            <div style={{ fontSize: 17, lineHeight: 1.5 }}>&ldquo;{i.statement}&rdquo;</div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button className={`btn${d?.answer === "confirmed" ? " primary" : ""}`} aria-pressed={d?.answer === "confirmed"} onClick={() => set(i.id, { answer: "confirmed" })}>That's right</button>
              <button className={`btn${d?.answer === "corrected" ? " primary" : ""}`} aria-pressed={d?.answer === "corrected"} onClick={() => set(i.id, { answer: "corrected" })}>Not quite</button>
            </div>
            {d?.answer === "corrected" && (
              <textarea rows={3} autoFocus value={d.correction} onChange={(e) => set(i.id, { correction: e.target.value })} maxLength={1000}
                aria-label="What's accurate" placeholder="What's accurate? Your words go to the team as written." />
            )}
          </section>
        );
      })}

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
          <span className="note">{ready.length} of {open.length} answered{ready.length < open.length ? ". You can send what you have." : ""}</span>
          <button className="btn primary" disabled={!ready.length || sending || (data.needsCode && !key && code !== null && code.length !== 6)} onClick={submit} style={{ background: data.color, borderColor: data.color }}>{sending ? "Sending…" : data.needsCode && !key && !noCode && code === null ? "Send me a code" : `Send to ${repFirst}`}</button>
        </div>
        <div className="note">Your answers are saved with your name and today's date and shared with {data.company}'s team working with you.</div>
      </section>
    </div></div>
  );
}
