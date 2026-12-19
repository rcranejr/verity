import { useEffect, useRef, useState } from "react";
import type { BuyerProposal as Data } from "../api";
import { ProposalDoc, plainSections } from "../components/ProposalDoc";
import { ProposalPages } from "../components/ProposalPages";

/** What the buyer opens from their link. No sign-in. It records what they read, so the rep knows what landed. */
export function BuyerProposal({ token }: { token: string }) {
  const preview = new URLSearchParams(window.location.search).has("preview");
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [question, setQuestion] = useState("");
  const [asked, setAsked] = useState(false);
  const [share, setShare] = useState<{ name: string; title: string; email: string } | null>(null);
  const [shared, setShared] = useState<string | null>(null);
  const seen = useRef(new Set<string>());
  const track = (body: Record<string, unknown>) =>
    preview ? Promise.resolve(null) : fetch(`/api/p/${token}/events`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json()).catch(() => null);

  useEffect(() => {
    fetch(`/api/p/${token}`).then(async (r) => { if (!r.ok) throw new Error("This link isn't valid."); return r.json(); })
      .then((d) => { setData(d); document.title = d.content.facts?.title ?? d.content.title ?? "Proposal"; track({ kind: "open" }); }).catch((e) => setError(e.message));
  }, [token]); // eslint-disable-line react-hooks/exhaustive-deps

  // A section counts as read once it has been on screen for a few seconds.
  useEffect(() => {
    if (!data) return;
    const timers = new Map<string, number>();
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const key = (e.target as HTMLElement).dataset.section!;
        if (e.isIntersecting && !seen.current.has(key)) timers.set(key, window.setTimeout(() => { seen.current.add(key); track({ kind: "section", section: key }); }, 4000));
        else { clearTimeout(timers.get(key)); timers.delete(key); }
      }
    }, { threshold: 0.6 });
    document.querySelectorAll("[data-section]").forEach((el) => io.observe(el));
    return () => { io.disconnect(); timers.forEach((t) => clearTimeout(t)); };
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error) return <div className="buyer"><div className="wrap" style={{ maxWidth: 860 }}><div className="card empty">{error}</div></div></div>;
  if (!data) return <div className="buyer"><div className="wrap"><div className="card empty">Loading…</div></div></div>;
  return (
    <div className="buyer">
      <div className="wrap">
        {preview && <div className="tile no-print" style={{ background: "var(--accent-soft)" }}>Preview of {data.recipient.name}'s copy. Your visit isn't counted.</div>}
        <div className="no-print" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <span className="note">{data.accountName} · for {data.recipient.name}</span>
          <button className="btn" onClick={() => window.print()}>Download PDF</button>
        </div>
        {data.content.facts && data.content.brand && data.content.sections
          ? <ProposalPages brand={data.content.brand} format={data.content.format ?? data.format} facts={data.content.facts} sections={data.content.sections} segs={data.content.segs ?? {}} highlight={false} buyer={data.accountName} />
          : <div className="card doc-card" style={{ padding: "40px 44px" }}>
              <ProposalDoc title={data.content.title ?? ""} preparedFor={data.content.preparedFor ?? ""} sections={plainSections((data.content.sections ?? []) as unknown as Parameters<typeof plainSections>[0])} highlight={false} />
            </div>}
        <div className="card no-print" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <b>Questions?</b>
          {asked ? <span className="note">Sent. You'll hear back soon.</span> : <>
            <textarea aria-label="Your question" rows={2} value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="Ask anything about this proposal" />
            <button className="btn primary" style={{ alignSelf: "flex-start" }} disabled={!question.trim()} onClick={() => { track({ kind: "question", note: question.trim() }); setAsked(true); }}>Send question</button>
          </>}
        </div>
        <div className="card no-print" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <b>Share with a colleague</b>
          {shared ? <><span className="note">Send them this link. It's theirs.</span><input readOnly value={shared} onFocus={(e) => e.target.select()} /></>
            : share ? <>
              <input aria-label="Their name" placeholder="Name" value={share.name} onChange={(e) => setShare({ ...share, name: e.target.value })} />
              <input aria-label="Their title" placeholder="Title" value={share.title} onChange={(e) => setShare({ ...share, title: e.target.value })} />
              <button className="btn primary" style={{ alignSelf: "flex-start" }} disabled={!share.name.trim() || preview}
                onClick={async () => { const r = await track({ kind: "share", name: share.name.trim(), title: share.title.trim() || null }); if (r?.token) setShared(`${window.location.origin}/p/${r.token}`); }}>Get their link</button>
            </> : <button className="btn" style={{ alignSelf: "flex-start" }} onClick={() => setShare({ name: "", title: "", email: "" })}>Share it</button>}
        </div>
      </div>
    </div>
  );
}
