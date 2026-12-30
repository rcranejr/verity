import { Link, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import type { AppDef, ScreenField } from "@verity/core";
import { api } from "../api";
import { AppView } from "../components/AppView";
import type { ShownScreen } from "../components/ScreenView";
import { Skeleton } from "../components/ui";

interface Live { id: string; name: string; def: AppDef; fields: (ScreenField[] | null)[]; canBuild: boolean; problems: string[]; results: (ShownScreen | null)[] | null }

/** An app this company built. Each person gets the parts, records and buttons that are already theirs. */
export function CustomScreen() {
  const { id } = useParams();
  const q = useQuery({ queryKey: ["screen", id], queryFn: () => api<Live>(`/screens/${id}`), refetchOnMount: "always" });
  if (q.isLoading) return <><Skeleton height={80} /><Skeleton height={300} /></>;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message ?? "Couldn't open this app"}</div>;
  const d = q.data;
  return (
    <>
      <div className="page-head"><div><h1>{d.name}</h1></div>
        {d.canBuild && <Link className="btn" to={`/screens/build?edit=${d.id}`}>Change this app</Link>}</div>
      {!d.def.blocks.length ? <div className="empty">Nothing in this app is part of your role.</div> : d.results ? <AppView key={d.id} def={d.def} fields={d.fields} results={d.results} />
        : <div className="error">This app needs fixing before it can open. {d.problems.join(" ")}{d.canBuild ? "" : " Someone with Vibe access can change it."}</div>}
    </>
  );
}
