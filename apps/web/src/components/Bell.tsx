import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { Icon } from "./ui";

interface Moment { id: string; kind: string; title: string; detail: string | null; link: string; at: string; read: boolean; dealName: string | null }

const ago = (iso: string) => {
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};
const ICON: Record<string, string> = { opened: "proposals", reading_value: "proposals", question: "coaching", forwarded: "users", contradiction: "alert", confirmed: "check", customer: "check", corrected: "alert", answered: "coaching", evidence_won: "spark" };

/** Buyer moments as they happen: who opened, read, asked, forwarded, or contradicted what we had. */
export function Bell() {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const q = useQuery({ queryKey: ["moments"], queryFn: () => api<{ items: Moment[]; unread: number }>("/moments"), refetchInterval: 30_000 });
  const read = useMutation({ mutationFn: () => api("/moments/read", { method: "POST", body: "{}" }), onSuccess: () => qc.invalidateQueries({ queryKey: ["moments"] }) });
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [open]);
  const unread = q.data?.unread ?? 0;
  return (
    <div className="bell" ref={box}>
      <button className="bellbtn" aria-label={`Buyer moments${unread ? `, ${unread} new` : ""}`} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Icon name="bell" />{unread > 0 && <span className="badge">{unread > 9 ? "9+" : unread}</span>}
      </button>
      {open && (
        <div className="bellpanel" role="dialog" aria-label="Buyer moments">
          <div className="bellhead">
            <b>Buyer moments</b>
            {unread > 0 && <button className="linkbtn" onClick={() => read.mutate()}>Mark all read</button>}
          </div>
          {!q.data?.items.length ? <div className="note" style={{ padding: 14 }}>Nothing yet. When a buyer opens, reads, asks or forwards, it shows here.</div> : (
            <ul>{q.data.items.map((m) => (
              <li key={m.id} className={m.read ? "" : "new"}>
                <Link to={m.link} onClick={() => setOpen(false)}>
                  <span className={`mk ${m.kind}`}><Icon name={ICON[m.kind] ?? "dot"} size={14} /></span>
                  <span className="txt"><span>{m.title}</span>{m.detail && <span className="note">{m.detail}</span>}<span className="note">{ago(m.at)}</span></span>
                </Link>
              </li>
            ))}</ul>
          )}
          <Link className="bellfoot" to="/settings/notifications" onClick={() => setOpen(false)}>Send these to Slack, Teams or email</Link>
        </div>
      )}
    </div>
  );
}
