import type { ReactNode } from "react";

export interface HeroStep { key: string; label: string; state: "past" | "now" | "next" | "warn"; note?: string }
/** The top of every main screen: what you're looking at, the money, and where it is on the line. */
export function Hero({ eyebrow, title, help, amount, amountNote, steps, label, children }: { eyebrow: string; title: ReactNode; help?: string | null; amount?: string | null; amountNote?: string | null; steps?: HeroStep[]; label: string; children?: ReactNode }) {
  return (
    <section className="chero" aria-label={label}>
      <div className="top">
        <div className="head"><div className="sub">{eyebrow}</div><h1>{title}</h1>{help && <p>{help}</p>}</div>
        {amount && <div className="amt"><b>{amount}</b>{amountNote && <div className="sub">{amountNote}</div>}</div>}
      </div>
      {!!steps?.length && <ol>{steps.map((s) => <li key={s.key} className={s.state} aria-current={s.state === "now" ? "step" : undefined}><i aria-hidden="true" /><span>{s.label}</span>{s.note && <em>{s.note}</em>}</li>)}</ol>}
      {children}
    </section>
  );
}
