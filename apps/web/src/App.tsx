import { useEffect, useState } from "react";
import { Navigate, Route, Routes, useNavigate } from "react-router-dom";
import { Journey } from "./pages/Journey";
import { Vibe } from "./pages/Vibe";
import { CustomScreen } from "./pages/CustomScreen";
import { PageContext } from "./components/Embedded";
import { ScreenBuilder } from "./pages/ScreenBuilder";
import { NotificationSettings } from "./pages/NotificationSettings";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, session, type Me } from "./api";
import { SideProvider } from "./components/Side";
import { Shell } from "./components/Shell";
import { SignIn } from "./pages/SignIn";
import { Ask } from "./pages/Ask";
import { Deals } from "./pages/Deals";
import { Company } from "./pages/Company";
import { Forecast } from "./pages/Forecast";
import { TeamForecast } from "./pages/TeamForecast";
import { Today } from "./pages/Today";
import { Integrations } from "./pages/Integrations";
import { Call } from "./pages/Call";
import { FollowUp } from "./pages/FollowUp";
import { Users } from "./pages/Users";
import { ComingSoon } from "./pages/ComingSoon";
import { Accounts } from "./pages/Accounts";
import { AccountDetails } from "./pages/AccountDetails";
import { Modules } from "./pages/Modules";
import { BuildBlock } from "./pages/BuildBlock";
import { VerticalStudio } from "./pages/VerticalStudio";
import { PersonalityEngine } from "./pages/PersonalityEngine";
import { TeamPace } from "./pages/TeamPace";
import { AccountGuide } from "./pages/AccountGuide";
import { MutualPlan } from "./pages/MutualPlan";
import { CSMWorkbench } from "./pages/CSMWorkbench";
import { OrgToday } from "./pages/OrgToday";
import { CustomerToday } from "./pages/CustomerToday";
import { SEWorkbench } from "./pages/SEWorkbench";
import { Customer, Customers } from "./pages/Customers";
import { Proposals } from "./pages/Proposals";
import { ProposalPage } from "./pages/Proposal";
import { BuyerProposal } from "./pages/BuyerProposal";
import { Capture } from "./pages/Capture";
import { ForecastCheck } from "./pages/ForecastCheck";
import { MondayReview } from "./pages/MondayReview";
import { EvidenceReview } from "./pages/EvidenceReview";
import { BuyerConfirm } from "./pages/BuyerConfirm";
import { SellProfiles } from "./pages/SellProfiles";
import { Branding } from "./pages/Branding";

export function App() {
  // The buyer's link works without signing in.
  const buyer = window.location.pathname.match(/^\/p\/([0-9a-f]{64})\/?$/);
  if (buyer) return <BuyerProposal token={buyer[1]!} />;
  const confirm = window.location.pathname.match(/^\/c\/([0-9a-f]{64})\/?$/);
  if (confirm) return <BuyerConfirm token={confirm[1]!} />;
  return <SignedInApp />;
}

function SignedInApp() {
  const [token, setToken] = useState(session.get());
  const qc = useQueryClient(), nav = useNavigate();
  useEffect(() => {
    const out = () => { setToken(null); qc.clear(); };
    window.addEventListener("verity:signed-out", out);
    return () => window.removeEventListener("verity:signed-out", out);
  }, [qc]);

  const me = useQuery({ queryKey: ["me", token], queryFn: () => api<Me>("/me"), enabled: !!token });

  if (!token) return <SignIn onSignedIn={(t) => { session.set(t); setToken(t); }} />;
  if (me.isLoading) return <div style={{ padding: 40 }}>Loading…</div>;
  if (!me.data) return <SignIn onSignedIn={(t) => { session.set(t); setToken(t); }} />;

  // The next person to sign in starts at the beginning, not on this page.
  const signOut = () => { nav("/"); session.clear(); setToken(null); qc.clear(); };
  return (
    <SideProvider me={me.data}><Shell me={me.data} onSignOut={signOut}>
      <PageContext.Provider value={<Pages me={me.data} />}><Pages me={me.data} /></PageContext.Provider>
    </Shell></SideProvider>
  );
}

/** Every page. An app a customer built shows these same pages inside it, so a feature works there exactly as it does here. */
function Pages({ me }: { me: Me }) {
  return (
    <Routes>
      <Route path="/" element={<Navigate to={me.start_with === "menu" ? "/today" : "/ask"} replace />} />
      <Route path="/ask" element={<Ask me={me} />} />
      <Route path="/deals" element={<Deals />} />
      <Route path="/deals/:id" element={<Company me={me} by="deal" />} />
      <Route path="/forecast" element={<Forecast leads={["manager", "vp", "cro", "revops", "admin"].includes(me.role)} />} />
      <Route path="/admin/users" element={<Users me={me} />} />
      <Route path="/admin/modules" element={<Modules me={me} />} />
      <Route path="/what-we-sell" element={<SellProfiles />} />
      <Route path="/admin/branding" element={<Branding />} />
      <Route path="/admin/journey" element={<Journey features={me.features ?? []} />} />
      <Route path="/vibe" element={me.vibe_access ? <Vibe /> : <div className="error">You need Vibe access for this page. An admin can give it to you on the Users page.</div>} />
      <Route path="/screens/build" element={me.vibe_access ? <ScreenBuilder me={me} /> : <div className="error">You need Vibe access to build apps. An admin can give it to you on the Users page.</div>} />
      <Route path="/screens/:id" element={<CustomScreen />} />
      <Route path="/settings/notifications" element={<NotificationSettings />} />
      <Route path="/settings/capture" element={<Capture />} />
      <Route path="/admin/verticals" element={<VerticalStudio />} />
      <Route path="/admin/personality" element={<PersonalityEngine />} />
      <Route path="/admin/personality/:id" element={<PersonalityEngine />} />
      <Route path="/admin/integrations" element={<Integrations me={me} />} />
      <Route path="/today" element={me.role === "se" ? <Navigate to="/se" replace /> : me.role === "csm" ? <Navigate to="/csm" replace /> : me.role === "cco" ? <CustomerToday /> : ["manager", "vp", "cro", "revops", "admin"].includes(me.role) ? <OrgToday /> : <Today />} />
      <Route path="/today/mine" element={<Today />} />
      <Route path="/csm" element={<CSMWorkbench />} />
      <Route path="/customer-health" element={<CustomerToday />} />
      <Route path="/meetings/:id" element={<Call by="meeting" />} />
      <Route path="/deals/:id/call" element={<Call by="deal" />} />
      <Route path="/follow-ups/:id" element={<FollowUp />} />
      <Route path="/accounts" element={<Accounts deals={me.role !== "csm"} />} />
      <Route path="/accounts/:id" element={<Company me={me} by="account" />} />
      <Route path="/accounts/:id/plan" element={<AccountGuide />} />
      <Route path="/accounts/:id/details" element={<AccountDetails />} />
      <Route path="/accounts/:id/edit" element={<Navigate to="../details" relative="path" replace />} />
      <Route path="/accounts/:id/mutual-plan" element={<MutualPlan />} />
      <Route path="/se" element={<SEWorkbench />} />
      <Route path="/customers" element={<Customers />} />
      <Route path="/customers/:id" element={<Customer />} />
      <Route path="/forecast-check" element={<ForecastCheck />} />
      <Route path="/team-forecast" element={<TeamForecast />} />
      <Route path="/team-pace" element={<TeamPace />} />
      <Route path="/build-block" element={<BuildBlock />} />
      <Route path="/proposals" element={<Proposals />} />
      <Route path="/proposals/:id" element={<ProposalPage />} />
      <Route path="/monday" element={<MondayReview meId={me.id} />} />
      <Route path="/coaching" element={<EvidenceReview />} />
      <Route path="*" element={<ComingSoon title="Page not found" />} />
    </Routes>
  );
}
