export function ComingSoon({ title, week }: { title: string; week?: string }) {
  return (
    <>
      <h1>{title}</h1>
      <div className="card note">{week ? `This module is scheduled for build week ${week}. Its design is on the canvas.` : "There's nothing at this address."}</div>
    </>
  );
}
