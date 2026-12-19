import type { ProposalSectionView } from "../api";

/**
 * The proposal as the buyer reads it. With `highlight` on (the rep's view), the buyer's words are green and our
 * estimates amber, and hovering shows where each came from. The buyer's copy and the PDF never show highlights.
 */
export function ProposalDoc({ title, preparedFor, sections, highlight, onSection }: {
  title: string; preparedFor: string; sections: ProposalSectionView[]; highlight: boolean; onSection?: (key: string) => void;
}) {
  const cls = (k: string) => (highlight && k === "said" ? "said" : highlight && k === "ours" ? "ours" : undefined);
  return (
    <article className="doc">
      <header>
        {preparedFor && <div className="for">For {preparedFor}</div>}
        <h1>{title}</h1>
        {highlight && <div className="legend no-print"><span><span className="said">Green</span> they told us</span><span><span className="ours">Amber</span> our estimate</span><span>Highlights are only for you.</span></div>}
      </header>
      {sections.map((s) => (
        <section key={s.key} data-section={s.key} onMouseEnter={onSection ? () => onSection(s.key) : undefined}>
          <h2>{s.title}</h2>
          {s.key === "next_steps" ? <ul className="steps">{s.segments.map((g, i) => <li key={i}><span className={cls(g.kind)} title={highlight ? g.source : undefined}>{g.text}</span></li>)}</ul>
            : s.segments.length > 0 && <p>{s.segments.map((g, i) => <span key={i}><span className={cls(g.kind)} title={highlight ? g.source : undefined}>{g.text}</span>{i < s.segments.length - 1 ? " " : ""}</span>)}</p>}
          {s.figures && (
            <div className="figs">{s.figures.map((f) => <div key={f.label} className="fig"><div className="lbl">{f.label}</div><div className="v"><span className={cls(f.kind)}>{f.value}</span></div></div>)}</div>
          )}
          {s.note && <p className="small">{s.note}</p>}
          {s.phases && (
            <div className="phases">{s.phases.map((ph, i) => (
              <div key={ph.step} className={i === 0 ? "phase first" : "phase second"}><div className="lbl">{ph.step}</div><div className="v">{ph.price}</div><p>{ph.body}</p></div>
            ))}</div>
          )}
        </section>
      ))}
    </article>
  );
}

/** The buyer's copy is stored as plain text; this shapes it for the same renderer. */
export const plainSections = (sections: { key: string; title: string; text: string[]; figures?: { label: string; value: string }[]; note?: string; phases?: ProposalSectionView["phases"] }[]): ProposalSectionView[] =>
  sections.map((s) => ({ key: s.key, title: s.title, segments: s.text.map((t) => ({ text: t, kind: "plain" as const })), figures: s.figures?.map((f) => ({ ...f, kind: "plain" as const })), note: s.note, phases: s.phases }));
