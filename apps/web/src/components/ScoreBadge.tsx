/** Truth score shown as a number with a colored bar. Color is never the only signal: the number is always shown. */
export function ScoreBadge({ score }: { score: number }) {
  const color = score >= 75 ? "var(--green)" : score >= 50 ? "var(--accent)" : score >= 25 ? "#c27a00" : "var(--red)";
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 110 }}>
      <b style={{ width: 28 }}>{score}</b>
      <div className="bar" style={{ flex: 1 }}><div style={{ width: `${score}%`, background: color }} /></div>
    </div>
  );
}
