import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type AdminUser, type Me, type Role } from "../api";
import { Avatar, Pill } from "../components/ui";

const ROLES: Role[] = ["rep", "manager", "vp", "cro", "cco", "revops", "admin", "se", "csm"];
const ROLE_LABEL: Record<Role, string> = { rep: "Rep", manager: "Manager", vp: "VP", cro: "Chief Revenue Officer", cco: "Chief Customer Officer", revops: "RevOps", admin: "Admin", se: "Solutions engineer", csm: "Customer success" };

export function Users({ me }: { me: Me }) {
  const qc = useQueryClient();
  const users = useQuery({ queryKey: ["admin-users"], queryFn: () => api<AdminUser[]>("/admin/users") });
  const refresh = () => qc.invalidateQueries({ queryKey: ["admin-users"] });
  const toggle = useMutation({
    mutationFn: (u: AdminUser) => api(`/admin/users/${u.id}`, { method: "PATCH", body: JSON.stringify({ active: !u.active }) }),
    onSuccess: refresh,
  });
  const access = useMutation({
    mutationFn: (u: AdminUser) => api(`/admin/users/${u.id}`, { method: "PATCH", body: JSON.stringify({ vibeAccess: !u.vibe_access }) }),
    onSuccess: () => { refresh(); qc.invalidateQueries({ queryKey: ["me"] }); },
  });
  const [form, setForm] = useState({ name: "", email: "", role: "rep" as Role, managerId: "" });
  const add = useMutation({
    mutationFn: () => api("/admin/users", { method: "POST", body: JSON.stringify({ ...form, managerId: form.managerId || null }) }),
    onSuccess: () => { setForm({ name: "", email: "", role: "rep", managerId: "" }); refresh(); },
  });
  if (me.role !== "admin") return <div className="error">Only admins can manage users.</div>;
  const byId = new Map(users.data?.map((u) => [u.id, u.name]));
  const submit = (e: FormEvent) => { e.preventDefault(); add.mutate(); };

  return (
    <>
      <div><div className="crumb">Admin</div><h1>Users</h1></div>
      <div className="note">With single sign-on connected, new hires, role changes and leavers sync here automatically.</div>
      <div className="note">Vibe access lets someone change the buyer journey, sales stages and custom fields for the whole company. No role includes it.</div>
      {access.error && <div className="error" role="alert">{(access.error as Error).message}</div>}
      <section className="card" style={{ padding: 8, overflowX: "auto" }}>
        <table style={{ minWidth: 760 }}>
          <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Manager</th><th>Status</th><th>Vibe access</th><th></th></tr></thead>
          <tbody>{users.data?.map((u) => (
            <tr key={u.id}>
              <td><span style={{ display: "inline-flex", alignItems: "center", gap: 10 }}><Avatar name={u.name} /><b>{u.name}</b></span></td><td>{u.email}</td><td>{ROLE_LABEL[u.role as Role] ?? u.role}</td>
              <td>{u.manager_id ? byId.get(u.manager_id) : "—"}</td>
              <td><Pill kind={u.active ? "verified" : "missing"}>{u.active ? "Active" : "Deactivated"}</Pill></td>
              <td><label className="vaccess"><input type="checkbox" checked={u.vibe_access} disabled={access.isPending || (!u.active && !u.vibe_access)} onChange={() => access.mutate(u)} aria-label={`Vibe access for ${u.name}`} />{u.vibe_access ? "Yes" : "No"}</label></td>
              <td>{u.id !== me.id && <button className="btn" style={{ padding: "6px 10px", fontSize: 13 }} onClick={() => toggle.mutate(u)}>{u.active ? "Deactivate" : "Reactivate"}</button>}</td>
            </tr>
          ))}</tbody>
        </table>
      </section>
      <form onSubmit={submit} className="card" style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "flex-end" }}>
        <h2 style={{ width: "100%" }}>Add a user</h2>
        <input aria-label="Name" placeholder="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <input aria-label="Email" placeholder="Email" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
        <select aria-label="Role" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as Role })}>{ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}</select>
        <select aria-label="Manager" value={form.managerId} onChange={(e) => setForm({ ...form, managerId: e.target.value })}>
          <option value="">No manager</option>
          {users.data?.filter((u) => u.active && u.role !== "rep").map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select>
        <button className="btn primary" disabled={!form.name || !form.email || add.isPending}>Add user</button>
        {add.error && <div className="error" style={{ width: "100%" }}>{(add.error as Error).message}</div>}
      </form>
    </>
  );
}
