import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type CrmChoices as Choices } from "../api";
import { Skeleton } from "./ui";

type Flag = "wonCustomer" | "wonPromises" | "wonToCrm" | "peopleToCrm";
function Switch({ on, label, note, disabled, flip }: { on: boolean; label: string; note?: string; disabled: boolean; flip: () => void }) {
  return <button type="button" role="switch" aria-checked={on} className="flip" disabled={disabled} onClick={flip}><span>{label}{note && <span className="note">{note}</span>}</span><i aria-hidden="true"><b /></i></button>;
}

/** The admin decides where deals start and what happens when one is won. Each choice saves as it's made, and the panel shows what it means. */
export function CrmChoices() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["crm-choices"], queryFn: () => api<Choices>("/crm-choices") });
  const save = useMutation({
    mutationFn: (x: Partial<Choices>) => api<Choices>("/crm-choices", { method: "PUT", body: JSON.stringify(x) }),
    onMutate: (x) => { const was = qc.getQueryData<Choices>(["crm-choices"]); if (was) qc.setQueryData(["crm-choices"], { ...was, ...x }); return { was }; },
    onError: (_e, _x, c) => { if (c?.was) qc.setQueryData(["crm-choices"], c.was); },
    onSuccess: () => { for (const k of ["company", "integrations"]) void qc.invalidateQueries({ queryKey: [k] }); },
    onSettled: () => qc.invalidateQueries({ queryKey: ["crm-choices"] }),
  });
  if (q.isLoading) return <Skeleton height={300} />;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message}</div>;
  const c = q.data, crm = c.crm ?? "your CRM", off = !c.canEdit || save.isPending;
  const flip = (k: Flag) => ({ on: c[k], disabled: off || (k !== "wonCustomer" && k !== "peopleToCrm" && !c.wonCustomer), flip: () => save.mutate({ [k]: !c[k] }) });
  const start = (v: "both" | "crm", title: string, note: string) => (
    <button type="button" className="pickone" aria-pressed={c.dealStart === v} disabled={off} onClick={() => c.dealStart !== v && save.mutate({ dealStart: v })}><b>{title}</b><span>{note}</span></button>);
  const goes: [string, string][] = [["The customer", "When they signed, and what they pay a year"], ["Who looks after them", "Their customer success manager and renewal date"],
    ...(c.wonPromises ? [["What we promised", "Everything still owed, and what the buyer said matters most"] as [string, string]] : []), ["Why they bought", "Their own confirmed words, ready for marketing to ask about using"]];
  return (
    <>
      <div className="choices">
        <section className="card">
          <h2>Where can a deal start?</h2>
          {start("both", "In Selverity or the CRM", "Reps see \u201cStart a deal\u201d on the company page. It\u2019s created in the CRM too.")}
          {start("crm", "Only in the CRM", "Reps don\u2019t see that button. New deals show up here from the CRM.")}
          <Switch label="Add new people to the CRM" note="People reps add after a call or a reply." {...flip("peopleToCrm")} />
        </section>
        <section className="card">
          <h2>When a deal is won</h2>
          <Switch label="Create the customer" {...flip("wonCustomer")} />
          <Switch label="Carry over what we promised" {...flip("wonPromises")} />
          <Switch label="Send it all to the CRM" note="So marketing and everyone else can use it." {...flip("wonToCrm")} />
          <p className="note">{c.canEdit ? "This applies to the whole company. Deals you already won stay as they are." : "Only an admin can change these."}</p>
        </section>
      </div>
      {save.error && <div className="error" role="alert">{(save.error as Error).message}</div>}
      <section className="chero wongoes" aria-live="polite">
        <h2>{!c.wonCustomer ? "Nothing happens by itself when you win" : c.wonToCrm ? `You win, and ${crm} gets this too` : "You win, and this stays in Selverity"}</h2>
        {c.wonCustomer && <div>{goes.map(([t, n]) => <div key={t}><b>{t}</b><span>{n}</span></div>)}</div>}
        {!c.crm && (c.wonToCrm || c.dealStart === "both") && <p>No CRM is connected yet, so everything stays in Selverity until you connect one below.</p>}
      </section>
    </>
  );
}
