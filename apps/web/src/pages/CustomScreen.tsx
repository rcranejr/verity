import { Link, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { filterText, type ScreenDef, type ScreenField } from "@verity/core";
import { api } from "../api";
import { ScreenView, type ShownScreen } from "../components/ScreenView";
import { Skeleton } from "../components/ui";

interface Live { id: string; name: string; def: ScreenDef; fields: ScreenField[]; canBuild: boolean; problems: string[]; result: ShownScreen | null }

/** A screen this company built, on the deals the person looking can see. */
export function CustomScreen() {
  const { id } = useParams();
  const q = useQuery({ queryKey: ["screen", id], queryFn: () => api<Live>(`/screens/${id}`), refetchOnMount: "always" });
  if (q.isLoading) return <><Skeleton height={80} /><Skeleton height={300} /></>;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message ?? "Couldn't open this screen"}</div>;
  const d = q.data;
  return (
    <>
      <div className="page-head"><div><h1>{d.name}</h1>
        {d.def.filters.length > 0 && <div className="note">{d.def.filters.map((f) => filterText(f, d.fields)).join(" · ")}</div>}</div>
        {d.canBuild && <Link className="btn" to={`/screens/build?edit=${d.id}`}>Change this screen</Link>}</div>
      {d.result ? <section className="card"><ScreenView key={d.id} def={d.def} fields={d.fields} s={d.result} /></section>
        : <div className="error">This screen needs fixing before it can show deals. {d.problems.join(" ")}{d.canBuild ? "" : " Someone with Vibe access can change it."}</div>}
    </>
  );
}
