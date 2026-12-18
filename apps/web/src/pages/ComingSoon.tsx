import { Icon } from "../components/ui";

export function ComingSoon({ title, week }: { title: string; week?: string }) {
  return (
    <>
      <h1>{title}</h1>
      <div className="card" style={{ display: "flex", gap: 16, alignItems: "center", padding: 28 }}>
        <span style={{ display: "grid", placeItems: "center", width: 48, height: 48, borderRadius: 12, background: "var(--accent-soft)", color: "var(--accent)" }}><Icon name="spark" size={24} /></span>
        <div>
          <b>{week ? `Scheduled for build week ${week}` : "There's nothing at this address."}</b>
          {week && <div className="note">The design for this module is on the canvas. Its features are listed in the build plan.</div>}
        </div>
      </div>
    </>
  );
}
