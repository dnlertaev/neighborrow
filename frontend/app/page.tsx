"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel } from "@/components/ui/alert-dialog";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "@/components/ui/select";
import { Table, TableHeader, TableHead, TableBody, TableRow, TableCell } from "@/components/ui/table";
import { Pagination, PaginationContent, PaginationItem } from "@/components/ui/pagination";
import { Skeleton } from "@/components/ui/skeleton";
import { Toaster } from "@/components/ui/sonner";
import { toast } from "sonner";
import { ApiError, NeighborrowApi, type User, type ResidentialComplex, type Category, type Listing, type Contacts, type Activity, type Page } from "@/lib/neighborrow-api";

// Without an explicit URL the API is assumed on port 8000 of the same host the page was opened on.
// The refresh cookie is SameSite=Lax, so "localhost" and "127.0.0.1" must not be mixed (different sites).
// Resolved lazily: this module can also be evaluated on the server, where `window` does not exist.
function apiBase() {
  if (process.env.NEXT_PUBLIC_NEIGHBORROW_API_URL) return process.env.NEXT_PUBLIC_NEIGHBORROW_API_URL;
  if (typeof window === "undefined") return "http://localhost:8000/api/v1";
  return `${window.location.protocol}//${window.location.hostname}:8000/api/v1`;
}
const api = new NeighborrowApi(apiBase);
function phoneDigits(raw: string) {
  const digits = raw.replace(/\D/g, "");
  return /^[78]\d{10}$/.test(digits) ? digits.slice(1) : digits.slice(0, 10);
}

function PhoneInput({ name = "phone", defaultValue = "", required }: { name?: string; defaultValue?: string; required?: boolean }) {
  const [digits, setDigits] = useState(() => phoneDigits(defaultValue));

  function pastePhone(event: React.ClipboardEvent<HTMLInputElement>) {
    // Normalize a formatted number before the browser applies maxLength.
    event.preventDefault();
    const input = event.currentTarget;
    const start = input.selectionStart ?? digits.length;
    const end = input.selectionEnd ?? start;
    const room = 10 - digits.length + end - start;
    const pasted = phoneDigits(event.clipboardData.getData("text/plain")).slice(0, room);
    if (!pasted) return;
    setDigits(digits.slice(0, start) + pasted + digits.slice(end));
    requestAnimationFrame(() => input.setSelectionRange(start + pasted.length, start + pasted.length));
  }

  return (
    <div className="phone-input">
      <span className="phone-prefix" aria-hidden="true">+7</span>
      <Input type="tel" autoFocus={!defaultValue} inputMode="numeric" maxLength={10} pattern="[0-9]{10}"
        title="Enter 10 digits after +7" placeholder="7001234567" autoComplete="tel-national"
        aria-label="Phone number, 10 digits after +7" required={required} value={digits}
        onChange={e => setDigits(e.target.value.replace(/\D/g, "").slice(0, 10))}
        onPaste={pastePhone} />
      <input type="hidden" name={name} value={digits ? `+7${digits}` : ""} />
    </div>
  );
}
const conditions = { good: "Good", like_new: "Like new", any_working: "Any working" };
type ListingKind = Listing["type"];
// Each listing type has its own wording; only offers describe an item's condition.
const listingForms: Record<ListingKind, { create: string; edit: string; titleLabel: string; titlePlaceholder: string; durationLabel: string; untilLabel: string; publish: string; hasCondition: boolean }> = {
  offer: { create: "Create an offer", edit: "Edit offer", titleLabel: "What would you like to share?", titlePlaceholder: "e.g. 3m ladder", durationLabel: "When is it available and for how long?", untilLabel: "Available until", publish: "Publish offer", hasCondition: true },
  request: { create: "Create a request", edit: "Edit request", titleLabel: "What are you looking for?", titlePlaceholder: "e.g. Garden hose", durationLabel: "When do you need it and for how long?", untilLabel: "Needed until", publish: "Publish request", hasCondition: false },
};
const backLabels: Record<string, string> = { explore: "Explore", listings: "My listings", dashboard: "Activity" };
function NotFound({ title = "Page not found", text = "The address may be mistyped, or the page has moved. Let’s get you back on track.", actions }: { title?: string; text?: string; actions: React.ReactNode }) {
  return <section className="not-found" aria-labelledby="not-found-title"><p className="not-found-code" aria-hidden="true">404</p><h1 id="not-found-title">{title}</h1><p>{text}</p><div className="button-row">{actions}</div></section>;
}
function TypeBadge({ type }: { type: ListingKind }) {
  return <span className={`type-badge type-${type}`}>{type === "offer" ? "Offer" : "Request"}</span>;
}
const activityLabels: Record<string, string> = { offer_created: "Offer created", request_created: "Request created", listing_updated: "Listing updated", listing_deleted: "Listing deleted", offer_requested: "Offer requested", request_response: "Request response" };
type Resource<T> = { data: T | null; error: string; loading: boolean; resourceKey: string | null };
function message(error: unknown) { return error instanceof ApiError ? error.message : "Cannot reach the server. Please check your connection and try again."; }
function qs(values: Record<string, string | number | boolean | undefined>) { return new URLSearchParams(Object.entries(values).filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)])).toString(); }
function useResource<T>(path: string | null, revision: number): Resource<T> {
  const [state, setState] = useState<Resource<T>>({ data: null, error: "", loading: false, resourceKey: null });
  const resourceKey = path ? `${path}:${revision}` : null;
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    api.request<T>(path, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setState({ data, error: "", loading: false, resourceKey });
    }).catch(error => { if (!controller.signal.aborted && error?.name !== "AbortError") setState({ data: null, error: message(error), loading: false, resourceKey }); });
    return () => controller.abort();
  }, [path, revision, resourceKey]);
  return state.resourceKey === resourceKey ? state : { data: null, error: "", loading: !!path, resourceKey };
}
function Picker({ value, onChange, options, label }: { value: string; onChange: (s: string) => void; options: { value: string; label: string }[]; label: string }) {
  return <Select value={value} onValueChange={onChange}><SelectTrigger aria-label={label}><SelectValue placeholder={`Select ${label.toLowerCase()}`} /></SelectTrigger><SelectContent>{options.map(x => <SelectItem value={x.value} key={x.value}>{x.label}</SelectItem>)}</SelectContent></Select>;
}
function SearchBox({ value, onChange, onSubmit, className = "" }: { value: string; onChange: (s: string) => void; onSubmit: () => void; className?: string }) {
  return <form className={`search-box ${className}`} onSubmit={e => { e.preventDefault(); onSubmit(); }}><input aria-label="Search for items" placeholder="Search for items..." maxLength={200} value={value} onChange={e => onChange(e.target.value)} />{value && <button type="button" aria-label="Clear search" onClick={() => onChange("")}>×</button>}</form>;
}
function LoadState({ loading, error, retry }: { loading: boolean; error: string; retry: () => void }) {
  if (error) return <div className="request-error" role="alert"><p>{error}</p><Button variant="outline" onClick={retry}>Try again</Button></div>;
  if (loading) return <div className="loading-state" role="status" aria-label="Loading"><Skeleton className="h-6 w-48" /><Skeleton className="h-24 w-full" /><span className="sr-only">Loading…</span></div>;
  return null;
}
function Pager({ data, page, onChange }: { data: Page<unknown> | null; page: number; onChange: (n: number) => void }) {
  if (!data || (!data.previous && !data.next)) return null;
  return <Pagination><PaginationContent><PaginationItem><Button variant="outline" disabled={!data.previous} onClick={() => onChange(page - 1)}>Previous</Button></PaginationItem><PaginationItem><span className="page-number" aria-live="polite">Page {page} · {data.count} results</span></PaginationItem><PaginationItem><Button variant="outline" disabled={!data.next} onClick={() => onChange(page + 1)}>Next</Button></PaginationItem></PaginationContent></Pagination>;
}
function safeLink(url: string) { try { const parsed = new URL(url); return ["https:", "http:"].includes(parsed.protocol) ? parsed.href : null; } catch { return null; } }
function ListingPhoto({ url, title }: { url: string; title: string }) {
  const validUrl = safeLink(url);
  return <>
    {validUrl && (
      // Listing photos are user-provided URLs, so Next image optimization is unavailable here.
      // eslint-disable-next-line @next/next/no-img-element
      <img src={validUrl} alt={title} referrerPolicy="no-referrer" onError={event => { event.currentTarget.hidden = true; const fallback = event.currentTarget.nextElementSibling as HTMLElement | null; if (fallback) fallback.hidden = false; }} />
    )}
    <div className="no-photo" hidden={!!validUrl}>No photo available</div>
  </>;
}
function dateLabel(date: string) { return new Date(date).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }); }
function deadlineLabel(date: string) { return new Date(`${date}T12:00:00`).toLocaleDateString(); }
function isAvailable(item: Listing) { return item.available && (!item.needed_until || item.needed_until >= new Date().toISOString().slice(0, 10)); }
function Card({ item, onOpen, onAction }: { item: Listing; onAction: (item: Listing) => void; onOpen: (id: number) => void }) {
  return <article className={`item-card item-${item.type}`}><div className="card-meta"><TypeBadge type={item.type} /><span>{item.mine ? "Your listing" : item.neighborhood || "Neighborhood not specified"}</span></div><button className="card-title" onClick={() => onOpen(item.id)}>{item.title}</button><p>{item.description}</p><div className="card-condition">{item.type === "offer" ? (item.condition ? `Condition: ${conditions[item.condition]}` : `Available for: ${item.duration}`) : `Needed: ${item.duration}`}</div><div className="card-user"><span className="user"><span className="avatar small" />{item.owner.display_name}</span>{item.type === "offer" && <strong className={isAvailable(item) ? "success" : "danger"}>{isAvailable(item) ? "Available" : "Unavailable"}</strong>}</div><Button variant={isAvailable(item) ? "default" : "secondary"} onClick={() => onAction(item)}>{!isAvailable(item) || item.mine || item.has_responded ? "View item" : item.type === "offer" ? "Request item" : "Offer help"}</Button></article>;
}

export default function Home() {
  const [route, setRoute] = useState("home"), [user, setUser] = useState<User | null>(null), [revision, setRevision] = useState(0);
  const [query, setQuery] = useState(""), [search, setSearch] = useState(""), [type, setType] = useState("all"), [category, setCategory] = useState("all"), [ordering, setOrdering] = useState("newest");
  const [page, setPage] = useState(1), [activityPage, setActivityPage] = useState(1), [matchPage, setMatchPage] = useState(1), [modal, setModal] = useState("");
  const [hidden, setHidden] = useState(false), [busy, setBusy] = useState(false), [formError, setFormError] = useState("");
  const [restoring, setRestoring] = useState(true);
  const [createCategory, setCreateCategory] = useState(""), [condition, setCondition] = useState("");
  const [residentialComplexId, setResidentialComplexId] = useState("");
  const busyRef = useRef(false);
  const [returnTo, setReturnTo] = useState("dashboard");
  const view = route.split("/")[0], idText = route.split("/")[1], itemId = /^\d+$/.test(idText || "") && Number(idText) > 0 ? Number(idText) : null;
  const dashboard = ["dashboard", "activity"].includes(view) || (view === "home" && !!user);
  const protectedPage = ["dashboard", "activity", "profile", "profile-edit", "listings", "create", "edit", "explore", "detail", "verify", "change-residence"].includes(view);
  const needsResidence = !!user && !user.is_resident_verified && !["profile", "profile-edit"].includes(view);
  const changingResidence = view === "change-residence" && !!user?.is_resident_verified;
  const profileEditing = view === "profile-edit";
  const editing = view === "edit", creating = view === "create", createType = route === "create/offer" ? "offer" : "request";
  const invalidate = () => setRevision(n => n + 1);
  const navigate = (path: string) => { setFormError(""); setModal(""); setRoute(path); setPage(1); window.history.pushState(null, "", `#${path}`); window.scrollTo({ top: 0 }); };
  const signInFor = (target: string) => { setReturnTo(target); navigate("signin"); };
  // The page a listing was opened from is kept in the hash (detail/<id>/<from>), so "Back" survives a reload.
  const fromSegment = route.split("/")[2] || "", backFrom = (view === "detail" || profileEditing) && Object.hasOwn(backLabels, fromSegment) ? fromSegment : "explore";
  const openItem = (id: number) => { setMatchPage(1); const from = view === "detail" ? backFrom : ["listings", "create", "edit"].includes(view) ? "listings" : dashboard ? "dashboard" : "explore"; navigate(`detail/${id}/${from}`); };
  const profileExit = profileEditing && itemId ? `detail/${itemId}/${backFrom}` : "profile";
  function startResponse(id: number) {
    if (!user) return signInFor(route);
    if (!user.phone) return navigate(`profile-edit/${id}/${backFrom}`);
    setModal("respond");
  }
  function openCardAction(item: Listing) {
    if (user && !user.phone && !item.mine && !item.has_responded && isAvailable(item)) {
      navigate(`profile-edit/${item.id}/${backFrom}`);
    } else {
      openItem(item.id);
    }
  }
  const startCreate = (kind: "offer" | "request") => { setCreateCategory(""); setCondition(""); if (!user) signInFor(`create/${kind}`); else navigate(user.is_resident_verified ? `create/${kind}` : "verify"); };
  const searchNow = () => { setSearch(query.trim()); setPage(1); if (!user) signInFor("explore"); else navigate(user.is_resident_verified ? "explore" : "verify"); };
  useEffect(() => { const sync = () => { setRoute(window.location.hash.slice(1) || "home"); setFormError(""); setModal(""); setPage(1); }; sync(); window.addEventListener("hashchange", sync); window.addEventListener("popstate", sync); return () => { window.removeEventListener("hashchange", sync); window.removeEventListener("popstate", sync); }; }, []);
  useEffect(() => api.subscribe(current => { setUser(current); setRevision(n => n + 1); setPage(1); if (!current) setModal(""); }), []);
  // Restore the session from the httpOnly refresh cookie; until then, neither "signed out" UI nor redirects.
  useEffect(() => { let active = true; void api.restore().finally(() => { if (active) setRestoring(false); }); return () => { active = false; }; }, []);
  useEffect(() => { const timer = setTimeout(() => { setSearch(query.trim()); setPage(1); }, 300); return () => clearTimeout(timer); }, [query]);
  const updateType = (value: string) => { setType(value); setPage(1); };
  const updateCategory = (value: string) => { setCategory(value); setPage(1); };
  const updateOrdering = (value: string) => { setOrdering(value); setPage(1); };
  const complexes = useResource<ResidentialComplex[]>(user && (!user.is_resident_verified || changingResidence) ? "/auth/residential-complexes" : null, revision);
  const selectableComplexes = (complexes.data || []).filter(complex => !changingResidence || complex.id !== user?.residential_complex?.id);
  const activeResidentialComplexId = selectableComplexes.some(complex => String(complex.id) === residentialComplexId) ? residentialComplexId : String(selectableComplexes[0]?.id ?? "");
  const categories = useResource<Category[]>(user?.is_resident_verified ? "/categories" : null, revision);
  const listing = useResource<Listing>(user?.is_resident_verified && (view === "detail" || editing) && itemId ? `/listings/${itemId}` : null, revision);
  const selected = listing.data;
  const contacts = useResource<Contacts>(selected && user?.is_resident_verified && (modal === "contact" || editing) ? `/listings/${selected.id}/contacts` : null, revision);
  const matches = useResource<Page<Listing>>(user?.is_resident_verified && view === "detail" && selected ? `/listings/${selected.id}/matches?page=${matchPage}` : null, revision);
  const feed = useResource<Page<Listing>>(user?.is_resident_verified && (view === "explore" || view === "listings") ? `/listings?${qs(view === "listings" ? { mine: true, page, page_size: 12 } : { type, category: category === "all" ? undefined : category, search, ordering, available: true, page, page_size: 12 })}` : null, revision);
  const activity = useResource<Page<Activity>>(dashboard && user?.is_resident_verified ? `/activity?page=${activityPage}` : null, revision);
  const activeCreateCategory = createCategory || (editing && selected ? String(selected.category) : creating ? String(categories.data?.[0]?.id ?? "") : "");
  const activeCondition = condition || (editing && selected ? selected.condition : "");
  // The type of an existing listing never changes while editing.
  const formType: ListingKind = editing && selected ? selected.type : createType;
  const form = listingForms[formType];

  async function run(action: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setFormError("");
    try { await action(); } catch (error) {
      if ((error as Error)?.name !== "AbortError") { const text = message(error); setFormError(text); toast.error(text); }
    } finally { busyRef.current = false; setBusy(false); }
  }
  function authenticate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); const data = new FormData(event.currentTarget), email = String(data.get("email")), password = String(data.get("password"));
    void run(async () => {
      if (view === "register") {
        await api.register({ email, password, password_repeat: String(data.get("confirm")), first_name: String(data.get("first_name")).trim(), last_name: String(data.get("last_name")).trim() });
        // Registration succeeded independently of login: never ask the user to register again if login fails.
        toast.success("Account created. You can now sign in."); navigate("signin");
      }
      const account = await api.login(email, password);
      navigate(account.is_resident_verified ? returnTo : "verify");
      setReturnTo("dashboard");
      toast.success("Signed in."); if (!account.phone) toast.info("Add your phone number to post listings or respond to neighbors.");
    });
  }
  function verifyResidence(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = String(new FormData(event.currentTarget).get("code") || "").trim();
    void run(async () => {
      await api.verifyResidence(Number(activeResidentialComplexId), code);
      invalidate();
      navigate("explore");
      toast.success(changingResidence ? "Residential complex changed. Your previous listings are hidden." : "Residential complex confirmed.");
    });
  }
  function saveProfile(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); const data = new FormData(event.currentTarget);
    void run(async () => { await api.updateProfile(Object.fromEntries(["phone", "social_url"].map(key => [key, String(data.get(key) || "").trim()]))); navigate(profileExit); toast.success("Profile saved."); });
  }
  function saveListing(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); const data = new FormData(event.currentTarget);
    void run(async () => {
      if (!activeCreateCategory) throw new ApiError(400, "Choose a category.");
      if (form.hasCondition && !activeCondition) throw new ApiError(400, "Choose the item's condition.");
      const payload = { ...(editing ? {} : { type: formType }), ...(form.hasCondition ? { condition: activeCondition } : {}), title: String(data.get("title")).trim(), description: String(data.get("description")).trim(), category: Number(activeCreateCategory), duration: String(data.get("duration")).trim(), needed_until: data.get("needed_until") || null, neighborhood: String(data.get("neighborhood") || "").trim(), image_url: String(data.get("image_url") || "").trim(), contact_social: String(data.get("contact_social") || "").trim() };
      const saved = await api.request<Listing>(editing ? `/listings/${selected?.id}` : "/listings", { method: editing ? "PATCH" : "POST", body: payload });
      invalidate(); openItem(saved.id); toast.success(editing ? "Listing updated." : "Listing published.");
    });
  }
  const showContact = () => { if (user) setModal("contact"); else signInFor(route); };
  const categoryOptions = (categories.data || []).map(c => ({ value: String(c.id), label: c.name }));
  const fieldError = formError ? <p role="alert" className="form-error">{formError}</p> : null;
  const feedContent = <><LoadState {...feed} retry={invalidate} />{!feed.loading && !feed.error && (feed.data?.results.length ? <div className="item-grid">{feed.data.results.map(item => <Card key={item.id} item={item} onOpen={openItem} onAction={openCardAction} />)}</div> : <div className="empty"><h2>{view === "listings" ? "No listings yet" : "No matching items"}</h2><p>{view === "listings" ? "Share something useful or ask a neighbor for help." : "Try another search or ask your neighbors."}</p><Button onClick={() => startCreate("request")}>Create a request</Button></div>)}<Pager data={feed.data} page={page} onChange={setPage} /></>;
  return <><Toaster position="bottom-right" /><header className="site-header"><a className="logo" href={user ? "#dashboard" : "#home"} aria-label="Neighborrow home">Neighborrow</a>{!user ? (restoring || view === "signin" || view === "register" ? null : <Button onClick={() => navigate("signin")}>Sign in</Button>) : !user.is_resident_verified ? <><nav aria-label="Main navigation"><a href="#verify">Confirm residential complex</a></nav><button className="user header-user" onClick={() => navigate("profile")}><span className="avatar" />{user.first_name || "My profile"}</button></> : <><nav aria-label="Main navigation"><a href="#explore">Explore</a><a href="#dashboard">Activity</a><a href="#listings">My listings</a></nav><SearchBox className="header-search" value={query} onChange={setQuery} onSubmit={searchNow} /><div className="button-row header-actions"><Button variant="outline" onClick={() => startCreate("offer")}>Offer item</Button><Button onClick={() => startCreate("request")}>Request item</Button></div><button className="user header-user" onClick={() => navigate("profile")}><span className="avatar" />{user.first_name || "My profile"}{user.last_name ? ` ${user.last_name.charAt(0)}.` : ""}</button></>}</header>
    <main className={`page ${view === "home" && !user && !restoring ? "landing" : ""} ${dashboard ? "dashboard" : ""}`} aria-busy={busy || restoring}>{user && !user.phone && view !== "profile-edit" && <div className="info-banner" role="status"><p>Add your phone number to post listings or respond to neighbors.</p><Button onClick={() => navigate("profile-edit")}>Add phone number</Button></div>}
      {!modal && fieldError}
      {restoring && !user ? <LoadState loading error="" retry={() => undefined} /> :
      protectedPage && !user ?<div className="empty"><h1 className="blue">Sign in to continue</h1><p>Use your account to manage listings and your profile.</p><Button onClick={() => signInFor(route)}>Sign in</Button></div> :
      (needsResidence || changingResidence) ? <section className="auth">
        <div className="heading">
          <h1 className="blue">{changingResidence ? "Change residential complex" : "Confirm residential complex"}</h1>
          <p>{changingResidence ? "Choose your new residential complex from the list and enter its code. Your current complex stays confirmed until the code is accepted; after the change, your previous listings will be hidden." : "Select your residential complex and enter its code."}</p>
          {changingResidence && <p className="current-complex">Current residential complex: <strong>{user?.residential_complex?.name}</strong></p>}
        </div>
        <LoadState {...complexes} retry={invalidate} />
        {complexes.data && (selectableComplexes.length ? <form onSubmit={verifyResidence}>
          <fieldset className="auth-form" disabled={busy}>
            <label>Residential complex<Picker label="Residential complex" value={activeResidentialComplexId}
              onChange={setResidentialComplexId}
              options={selectableComplexes.map(complex => ({ value: String(complex.id), label: complex.name }))} /></label>
            <label>Residential complex code<Input name="code" type="password" required autoComplete="off"
              placeholder="Enter residential complex code" /></label>
            <Button type="submit" disabled={!selectableComplexes.some(complex => String(complex.id) === activeResidentialComplexId)}>
              {busy ? "Checking…" : changingResidence ? "Change residential complex" : "Confirm residential complex"}
            </Button>
            {changingResidence && <Button type="button" variant="outline" onClick={() => navigate("dashboard")}>Cancel</Button>}
          </fieldset>
        </form> : <p className="muted">{changingResidence ? "No other residential complexes are available yet." : "No residential complexes are available yet. Contact an administrator."}</p>)}
      </section> :
      view === "home" && !user ? <><section className="hero"><div className="heading"><h1>Borrow and share with your neighbors</h1><p>Find useful items and help people in your residential complex.</p></div><div className="hero-actions"><Button onClick={() => navigate("register")}>Create account</Button><p className="auth-switch">Already have an account? <a href="#signin">Sign in</a></p></div></section><section className="how-it-works" aria-labelledby="how-it-works-title"><h2 id="how-it-works-title">How it works</h2><ol>{["Create an account", "Confirm your residential complex with its code", "Browse offers, post requests, and contact neighbors"].map((step, i) => <li key={step}><span className="step-number" aria-hidden="true">{i + 1}</span><span>{step}</span></li>)}</ol></section></> :
      view === "explore" ? <><h1 className="blue">Explore</h1>{!user && <SearchBox value={query} onChange={setQuery} onSubmit={searchNow} />}<Tabs value={type} onValueChange={updateType} className="explore-tabs"><div className="explore-controls"><TabsList><TabsTrigger value="all">All</TabsTrigger><TabsTrigger value="request">Requests</TabsTrigger><TabsTrigger value="offer">Offers</TabsTrigger></TabsList></div><><LoadState {...categories} retry={invalidate} /><div className="filter-panel"><Picker label="Category" value={category} onChange={updateCategory} options={[{ value: "all", label: "All categories" }, ...categoryOptions]} /><Picker label="Sort" value={ordering} onChange={updateOrdering} options={[{ value: "newest", label: "Newest first" }, { value: "oldest", label: "Oldest first" }]} /><Button variant="secondary" onClick={() => { setQuery(""); updateCategory("all"); updateOrdering("newest"); }}>Reset</Button></div></>{["all", "request", "offer"].map(t => <TabsContent key={t} value={t}>{feedContent}</TabsContent>)}</Tabs></> :
      dashboard && user ? <><div className="dashboard-heading"><h1 className="blue">Dashboard</h1><div className="location"><span><span className="muted">Residential complex: </span><strong>{user.residential_complex?.name}</strong></span><Button variant="secondary" onClick={() => navigate("change-residence")}>Change</Button></div></div><section className="quick-section"><h3>Quick actions</h3><div className="quick-grid">{[{ title: "Create a request", text: "Ask neighbors for what you need", action: () => startCreate("request") }, { title: "Create an offer", text: "Share items with your neighbors", action: () => startCreate("offer") }, { title: "Explore requests", text: "See how you can help nearby", action: () => { updateType("request"); navigate("explore"); } }, { title: "Explore offers", text: "Find useful items near you", action: () => { updateType("offer"); navigate("explore"); } }].map((a, i) => <button className={`quick-card ${i % 2 === 0 ? "primary-card" : ""}`} key={a.title} onClick={a.action}><span className="quick-icon" /><h4>{a.title}</h4><p>{a.text}</p></button>)}</div></section><section className="activity-section"><div className="section-title"><h3>Recent activity</h3><button className="underlined" onClick={() => setHidden(!hidden)}>{hidden ? "Show" : "Hide"}</button></div>{!hidden && <><LoadState {...activity} retry={invalidate} />{activity.data && (activity.data.results.length ? <><div className="activity-table"><Table><TableHeader><TableRow>{["User", "Type", "Item", "Date & Time", "Description"].map(x => <TableHead key={x}>{x}</TableHead>)}</TableRow></TableHeader><TableBody>{activity.data.results.map((a, i) => <TableRow key={a.id}><TableCell><span className="user"><span className={`avatar ${i % 2 === 0 ? "pale" : ""}`} />{a.actor?.display_name || "Deleted account"}</span></TableCell><TableCell><span className={`activity-tag tag-${a.type.replaceAll("_", "-")}`}>{activityLabels[a.type] || a.type}</span></TableCell><TableCell>{a.listing ? <button className="text-link" onClick={() => openItem(a.listing!)}>{a.item_title}</button> : a.item_title}</TableCell><TableCell><time dateTime={a.created_at}>{dateLabel(a.created_at)}</time></TableCell><TableCell>{a.description}</TableCell></TableRow>)}</TableBody></Table></div><Pager data={activity.data} page={activityPage} onChange={setActivityPage} /></> : <div className="empty"><h3>No activity yet</h3><p>Create a listing or respond to a neighbor to get started.</p></div>)}</>}</section></> :
      view === "signin" || view === "register" ? <section className="auth"><div className="heading"><h1 className="blue">{view === "signin" ? "Sign in" : "Create an account"}</h1><p>{view === "signin" ? "Welcome back! Sign in to your account." : "Join your neighborhood and start sharing."}</p></div><form key={view} onSubmit={authenticate}><fieldset disabled={busy} className="auth-form">{view === "register" && <><label>Name<Input name="first_name" required maxLength={150} autoComplete="given-name" placeholder="Enter your name" /></label><label>Surname<Input name="last_name" required maxLength={150} autoComplete="family-name" placeholder="Enter your surname" /></label></>}<label>Email<Input name="email" type="email" required autoComplete="email" placeholder="Enter your email" /></label><label>Password<Input name="password" type="password" required minLength={view === "register" ? 8 : undefined} autoComplete={view === "signin" ? "current-password" : "new-password"} placeholder="Enter your password" /></label>{view === "register" && <label>Confirm password<Input name="confirm" type="password" required minLength={8} autoComplete="new-password" placeholder="Confirm your password" /></label>}<Button type="submit">{busy ? "Please wait…" : view === "signin" ? "Sign in" : "Register"}</Button><p className="auth-switch">{view === "signin" ? "Don’t have an account? " : "Already have an account? "}<a href={view === "signin" ? "#register" : "#signin"}>{view === "signin" ? "Register" : "Sign in"}</a></p></fieldset></form></section> :
      (view === "profile" || view === "profile-edit") && user ? <form onSubmit={saveProfile}><fieldset className="profile-page" disabled={busy}>{!profileEditing && <h3>Account information</h3>}<div className="profile-top"><div className="profile-person"><div className="profile-avatar" /><div><h2>{`${user.first_name} ${user.last_name}`.trim() || "My profile"}</h2><p>{user.email}</p></div></div>{profileEditing ? <div className="button-row"><Button variant="destructive" type="button" onClick={() => navigate(profileExit)}>Cancel</Button><Button type="submit">{busy ? "Saving…" : "Save changes"}</Button></div> : <Button type="button" onClick={() => navigate("profile-edit")}>Edit profile</Button>}</div><div className="profile-fields" key={`${view}-${user.id}`}>{([['first_name', 'Name'], ['last_name', 'Surname'], ['email', 'Email'], ['phone', 'Phone'], ['social_url', 'Social profile link']] as const).map(([key, label]) => !profileEditing || (key !== "phone" && key !== "social_url") ? <div className="profile-field" key={key}><span>{label}</span><p className={`profile-value${profileEditing ? " locked" : ""}`}>{user[key] || "Not set"}</p></div> : key === "phone" ? <label key={key}>{label}<PhoneInput required defaultValue={user.phone} /></label> : <label key={key}>{label}<Input name={key} type="url" defaultValue={user[key]} maxLength={500} /></label>)}<div className="profile-field"><span>Residential complex</span><p className={`profile-value${profileEditing ? " locked" : ""}`}>{user.residential_complex?.name || "Not confirmed"}</p></div></div>{!profileEditing && <div className="account-settings"><section><h3>Account settings</h3><div className="button-row"><Button variant="secondary" type="button" onClick={() => setModal("password")}>Change password</Button><Button variant="secondary" type="button" onClick={() => navigate("change-residence")}>Change residential complex</Button></div></section><section><h3>Account actions</h3><div className="button-row"><Button variant="outline" type="button" onClick={() => void run(async () => { try { await api.logout(); } finally { navigate("home"); } })}>Logout</Button><Button variant="destructive" type="button" onClick={() => setModal("delete")}>Delete account</Button></div></section></div>}<p className="preview-note">Your phone number is visible to neighbors in your residential complex when they open the contacts of your listings.</p></fieldset></form> :
      (creating || editing) && user ? <><div className="form-heading">{(!editing || selected) && <TypeBadge type={formType} />}<h1 className="blue">{editing ? (selected ? form.edit : "Edit listing") : form.create}</h1></div><LoadState loading={categories.loading || (editing && (listing.loading || contacts.loading))} error={categories.error || (editing ? listing.error || contacts.error : "")} retry={invalidate} />{(!editing || (selected && contacts.data)) && categories.data && (creating && !user.phone ? <div className="empty"><p>Add your phone number to your profile to publish listings.</p><Button onClick={() => navigate("profile-edit")}>Go to profile</Button></div> : editing && selected?.owner.id !== user.id ? <div className="empty"><p>You can only edit your own listings.</p><Button onClick={() => openItem(selected!.id)}>Back to item</Button></div> : <form key={editing ? selected?.id : createType} onSubmit={saveListing}><fieldset className="listing-form" disabled={busy}><label>{form.titleLabel}<Input name="title" placeholder={form.titlePlaceholder} required maxLength={100} defaultValue={editing ? selected?.title : ""} /></label><label className="category-field">Category<Picker label="Category" value={activeCreateCategory} onChange={setCreateCategory} options={categoryOptions} /></label><label>Description<textarea name="description" placeholder="Tell your neighbors a little more..." required rows={4} maxLength={2000} defaultValue={editing ? selected?.description : ""} /></label><div className="form-row"><label>{form.durationLabel}<Input name="duration" placeholder="e.g. Today, for 2 hours" required maxLength={100} defaultValue={editing ? selected?.duration : ""} /></label>{form.hasCondition && <label>Condition<Picker label="Condition" value={activeCondition} onChange={setCondition} options={Object.entries(conditions).map(([value, label]) => ({ value, label }))} /></label>}</div><div className="form-row"><label>{form.untilLabel} (optional)<Input type="date" name="needed_until" defaultValue={editing ? selected?.needed_until || "" : ""} /></label><label>Neighborhood<Input name="neighborhood" maxLength={150} placeholder="e.g. Almaly, Almaty" defaultValue={editing ? selected?.neighborhood : ""} /></label></div><label>Photo URL (optional)<Input name="image_url" type="url" maxLength={1000} placeholder="https://…" defaultValue={editing ? selected?.image_url : ""} /></label><label>Social profile link (optional)<Input name="contact_social" type="url" maxLength={500} placeholder="https://…" defaultValue={editing ? contacts.data?.social_url : ""} /></label><p className="preview-note">Neighbors will see the phone number from your profile and the social link above.</p><div className="button-row"><Button type="submit" disabled={!activeCreateCategory || (form.hasCondition && !activeCondition)}>{busy ? "Saving…" : editing ? "Save changes" : form.publish}</Button><Button type="button" variant="outline" onClick={() => navigate("listings")}>Cancel</Button></div></fieldset></form>)}</> :
      view === "detail" ? <><a href={`#${backFrom}`} className="text-link">Back to {backLabels[backFrom]}</a>{!itemId ? <NotFound title="Listing not found" text="This listing doesn’t exist or the link is broken." actions={<Button onClick={() => navigate(backFrom)}>Back to {backLabels[backFrom]}</Button>} /> :<LoadState {...listing} retry={invalidate} />}{selected && <><div className="detail-grid"><div className="detail-image"><ListingPhoto url={selected.image_url} title={selected.title} /></div><section className="detail-panel"><div className="section-title"><h2>{selected.title}</h2><time className="muted small-text" dateTime={selected.created_at}>{dateLabel(selected.created_at)}</time></div><div className="detail-type"><TypeBadge type={selected.type} /><span className="muted small-text">{selected.type === "offer" ? "A neighbor is sharing this item" : "A neighbor is looking for this item"}</span></div><p className="small-text">{selected.description}</p><dl className="detail-facts"><div><dt>Category</dt><dd>{selected.category_name}</dd></div><div><dt>Duration</dt><dd>{selected.duration}</dd></div>{selected.type === "offer" && selected.condition && <div><dt>Condition</dt><dd>{conditions[selected.condition]}</dd></div>}{selected.needed_until && <div><dt>{listingForms[selected.type].untilLabel}</dt><dd>{deadlineLabel(selected.needed_until)}</dd></div>}{selected.neighborhood && <div><dt>Neighborhood</dt><dd>{selected.neighborhood}</dd></div>}</dl><div className="detail-person"><span className="user"><span className="avatar pale" />{selected.owner.display_name}</span>{selected.owner.id === user?.id && <span className="muted">Your listing</span>}</div><div className="button-row">{selected.owner.id !== user?.id && <Button disabled={busy || !isAvailable(selected) || selected.has_responded} onClick={() => startResponse(selected.id)}>{selected.has_responded ? "Response saved" : selected.type === "offer" ? "Request item" : "Offer help"}</Button>}{selected.owner.id !== user?.id && <Button variant="secondary" onClick={showContact}>Show contacts</Button>}</div>{selected.owner.id === user?.id && <div className="button-row"><Button variant="outline" disabled={busy} onClick={() => { setCreateCategory(""); setCondition(""); navigate(`edit/${selected.id}`); }}>Edit listing</Button><Button variant="destructive" disabled={busy} onClick={() => setModal("delete-listing")}>Delete</Button></div>}</section></div><section className="matching"><h3>{selected.type === "request" ? "Offers in this category" : "Requests in this category"}</h3><LoadState {...matches} retry={invalidate} />{matches.data && (matches.data.results.length ? <div className="item-grid">{matches.data.results.map(item => <Card key={item.id} item={item} onOpen={openItem} onAction={openCardAction} />)}</div> : <p className="muted">No matching listings yet.</p>)}<Pager data={matches.data} page={matchPage} onChange={setMatchPage} /></section></>}</> :
      view === "listings" ? <><div className="section-title"><h1 className="blue">My listings</h1></div>{feedContent}</> : <NotFound actions={user ? <><Button onClick={() => navigate("dashboard")}>Go to dashboard</Button>{user.is_resident_verified && <Button variant="outline" onClick={() => navigate("explore")}>Explore listings</Button>}</> : <><Button onClick={() => navigate("home")}>Go to home page</Button><Button variant="outline" onClick={() => navigate("signin")}>Sign in</Button></>} />}
    </main><footer className="preview-footer">Neighborrow · Borrow, share, help nearby.</footer>
    <Dialog open={!!modal && !["delete", "delete-listing"].includes(modal)} onOpenChange={open => { if (!open && !busy) { setModal(""); setFormError(""); } }}><DialogContent><DialogHeader><DialogTitle>{{ respond: "Respond to this listing", contact: "Contact details", password: "Change password" }[modal] || "Neighborrow"}</DialogTitle><DialogDescription>{modal === "respond" ? "Your response will appear in your neighbor’s activity. Use their shared contacts to arrange the details." : modal === "contact" ? "Contact information shared by the owner of this listing." : "Enter your current password and choose a new one. You’ll need to sign in again."}</DialogDescription></DialogHeader>{fieldError}
      {modal === "respond" && selected && user?.phone && <Button disabled={busy} onClick={() => void run(async () => { const result = await api.request<{ created: boolean }>(`/listings/${selected.id}/interest`, { method: "POST" }); setModal(""); invalidate(); toast.success(result.created ? "Response saved. Your neighbor can see it in their activity." : "You have already responded."); })}>{busy ? "Saving…" : "Confirm response"}</Button>}
      {modal === "contact" && <><LoadState {...contacts} retry={invalidate} />{contacts.data && <div className="contact-details">{contacts.data.phone && <p><strong>Phone</strong><span>{contacts.data.phone}</span></p>}{safeLink(contacts.data.social_url) && <p><strong>Social profile</strong><a href={safeLink(contacts.data.social_url)!} target="_blank" rel="noopener noreferrer">Open profile ↗</a></p>}{!contacts.data.phone && !safeLink(contacts.data.social_url) && <p>The owner has not shared contact information.</p>}</div>}</>}
      {modal === "password" && <form onSubmit={e => { e.preventDefault(); const f = new FormData(e.currentTarget); void run(async () => { await api.changePassword(String(f.get("current_password")), String(f.get("new_password")), String(f.get("new_password_repeat"))); navigate("signin"); toast.success("Password changed. Please sign in again."); }); }}><fieldset className="modal-form" disabled={busy}><label>Current password<Input type="password" name="current_password" required autoComplete="current-password" /></label><label>New password<Input type="password" name="new_password" required minLength={8} autoComplete="new-password" /></label><label>Confirm new password<Input type="password" name="new_password_repeat" required minLength={8} autoComplete="new-password" /></label><Button>{busy ? "Saving…" : "Change password"}</Button></fieldset></form>}
    </DialogContent></Dialog>
    <AlertDialog open={modal === "delete" || modal === "delete-listing"} onOpenChange={open => { if (!open && !busy) { setModal(""); setFormError(""); } }}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{modal === "delete" ? "Delete your account?" : "Delete this listing?"}</AlertDialogTitle><AlertDialogDescription>{modal === "delete" ? "Your account and all your listings will be permanently deleted. Enter your current password to confirm." : "This listing will be permanently removed. This cannot be undone."}</AlertDialogDescription></AlertDialogHeader>{fieldError}<form onSubmit={e => { e.preventDefault(); const f = new FormData(e.currentTarget); void run(async () => { if (modal === "delete") { await api.deleteAccount(String(f.get("current_password"))); navigate("home"); toast.success("Account deleted."); } else if (selected) { await api.request(`/listings/${selected.id}`, { method: "DELETE" }); setModal(""); invalidate(); navigate("listings"); toast.success("Listing deleted."); } }); }}><fieldset className="modal-form" disabled={busy}>{modal === "delete" && <label>Current password<Input type="password" name="current_password" required autoComplete="current-password" /></label>}<AlertDialogFooter><AlertDialogCancel type="button">Cancel</AlertDialogCancel><Button variant="destructive" type="submit">{busy ? "Deleting…" : modal === "delete" ? "Delete account" : "Delete listing"}</Button></AlertDialogFooter></fieldset></form></AlertDialogContent></AlertDialog>
  </>;
}
