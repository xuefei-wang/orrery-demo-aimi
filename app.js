// Shell: hash router + nav + theme, for ONE domain fixed per page. Views get
// render(root, params) where params is a plain object parsed from the hash
// query (#/view?a=1&b=2).
import { loadDomains, setDomain } from "./data.js";

const ALL_ROUTES = [
  { id: "search", label: "Search", mod: () => import("./views/all.js") },
  { id: "overview", label: "Overview", mod: () => import("./views/overview.js") },
  { id: "translation", label: "Translation", mod: () => import("./views/translation.js") },
  { id: "graph", label: "Graph", mod: () => import("./views/graph.js") },
  { id: "matrix", label: "Matrix", mod: () => import("./views/matrix.js") },
  { id: "plots", label: "Plots", mod: () => import("./views/plots.js") },
  { id: "claims", label: "Claims", mod: () => import("./views/claims.js") },
  { id: "lenses", label: "Lenses", mod: () => import("./views/lenses.js") },
  { id: "hypotheses", label: "Hypotheses", mod: () => import("./views/hypotheses.js") },
  { id: "failure-modes", label: "Failure modes", mod: () => import("./views/failure-modes.js") },
  { id: "opportunities", label: "Opportunities", mod: () => import("./views/opportunities.js") },
  { id: "shifts", label: "Shifts", mod: () => import("./views/shifts.js") },
  { id: "audit", label: "Audit", mod: () => import("./views/audit.js") },
];

// The nav shows only the three main tabs, in this order. Every other route
// stays out of the nav (HIDDEN) but still opens by deep link (#/matrix).
const NAV_IDS = ["overview", "graph", "claims"];

// A page may name its routes: <html data-routes="search,graph"> allows only
// those. Other pages allow every route except the ones that only some pages
// name: "search" (the All-domains page) and "translation" (a domain with a
// translation table). Of the allowed routes, the nav shows the NAV_IDS ones;
// a page that allows none of them (the All-domains page, data-routes="search")
// shows its own routes, in its order, and opens on the first.
const wanted = (document.documentElement.dataset.routes || "")
  .split(",")
  .map((x) => x.trim())
  .filter(Boolean);
const allowed = wanted.length
  ? wanted.map((id) => ALL_ROUTES.find((r) => r.id === id)).filter(Boolean)
  : ALL_ROUTES.filter((r) => !["search", "translation"].includes(r.id));
const inNav = NAV_IDS.map((id) => allowed.find((r) => r.id === id)).filter(Boolean);
let ROUTES = inNav.length ? inNav : allowed;
let HIDDEN = allowed.filter((r) => !ROUTES.includes(r)); // a deep link still opens them

const nav = document.getElementById("nav");
const view = document.getElementById("view");
nav.setAttribute("aria-label", "Views");
let pageLabel = document.getElementById("brand-name")?.textContent || "Orrery";

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function buildNav() {
  for (const r of ROUTES) {
    const a = document.createElement("a");
    a.href = `#/${r.id}`;
    a.textContent = r.label;
    a.dataset.id = r.id;
    nav.appendChild(a);
  }
}

function parseHash() {
  const raw = location.hash.replace(/^#\/?/, "");
  const [path, query = ""] = raw.split("?");
  const id = (path || ROUTES[0].id).split("/")[0];
  const params = {};
  for (const [k, v] of new URLSearchParams(query)) params[k] = v;
  const r = ROUTES.find((x) => x.id === id) || HIDDEN.find((x) => x.id === id);
  // An unknown route (an old or mistyped link) opens the first tab. Correct
  // the address too, so the URL and the active tab agree.
  if (!r) {
    if (path) history.replaceState(null, "", `#/${ROUTES[0].id}`);
    return { route: ROUTES[0], params: {} };
  }
  return { route: r, params };
}

// The nav scrolls sideways when the tabs do not fit; keep the active one in
// view. Run again once the web font is in, because it changes tab widths.
function centerActiveTab() {
  const a = nav.querySelector("a.active");
  if (a && nav.scrollWidth > nav.clientWidth)
    nav.scrollLeft = a.offsetLeft - nav.offsetLeft - (nav.clientWidth - a.offsetWidth) / 2;
}
document.fonts?.addEventListener("loadingdone", centerActiveTab);

let token = 0;
async function route() {
  const { route: r, params } = parseHash();
  const mine = ++token;
  for (const a of nav.querySelectorAll("a")) {
    const on = a.dataset.id === r.id;
    a.classList.toggle("active", on);
    if (on) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
  centerActiveTab();
  // The first tab keeps the plain page title; other tabs put their name first.
  document.title =
    r === ROUTES[0] ? `${pageLabel} · Orrery` : `${r.label} · ${pageLabel} · Orrery`;
  // Full-bleed views own their own scrolling (a canvas beside an inspector).
  view.className = ["graph", "matrix", "plots"].includes(r.id) ? "view full" : "view";
  view.innerHTML = `<div class="empty" role="status">Loading ${r.label}…</div>`;
  try {
    const mod = await r.mod();
    if (mine !== token) return; // a newer navigation superseded this one
    view.innerHTML = "";
    await mod.render(view, params);
  } catch (e) {
    if (mine !== token) return;
    const home = ROUTES[0];
    view.innerHTML = `<div class="empty empty-error" role="alert">
      <p class="empty-title">Could not load ${r.label}.</p>
      <p class="mono">${esc(e.message)}</p>
      <p><button type="button" class="btn" data-retry>Try again</button>${
        r === home ? "" : ` <a class="btn" href="#/${home.id}">Go to ${home.label}</a>`
      }</p></div>`;
    view.querySelector("[data-retry]").addEventListener("click", route);
    console.error(e);
  }
}

// Theme toggle (persisted, best-effort).
const root = document.documentElement;
try {
  const saved = localStorage.getItem("skb-theme");
  if (saved) root.dataset.theme = saved;
} catch {}
// ?theme=dark|light in the URL wins for this visit (links, screenshots).
const urlTheme = new URLSearchParams(location.search).get("theme");
if (urlTheme === "dark" || urlTheme === "light") root.dataset.theme = urlTheme;
const toggle = document.getElementById("theme-toggle");
// The button tells screen readers what it does; the browser bar colour
// follows the page background.
function syncTheme() {
  const dark = root.dataset.theme === "dark";
  toggle.setAttribute("aria-label", dark ? "Use the light theme" : "Use the dark theme");
  toggle.title = toggle.getAttribute("aria-label");
  const meta = document.querySelector('meta[name="theme-color"]');
  const bg = getComputedStyle(root).getPropertyValue("--bg").trim();
  if (meta && bg) meta.content = bg;
}
syncTheme();
toggle.addEventListener("click", () => {
  const next = root.dataset.theme === "dark" ? "light" : "dark";
  root.dataset.theme = next;
  try {
    localStorage.setItem("skb-theme", next);
  } catch {}
  syncTheme();
  window.dispatchEvent(new CustomEvent("themechange"));
});

// The domain is FIXED per page: each dashboard page declares it on
// <html data-domain="…">. The landing page lists domains and does not load
// this engine. Brand text + browser title come from the domain's entry in
// domains.json; the brand links back to the landing page (../). The
// All-domains page (<html data-joined>) has no entry there.
const DOMAIN = document.documentElement.dataset.domain;
const JOINED = !!document.documentElement.dataset.joined;

async function initDomain() {
  if (!DOMAIN) throw new Error("this page has no data-domain on <html>");
  setDomain(DOMAIN); // set first, so views still load if domains.json is missing
  let label = "All domains";
  if (!JOINED) {
    const domains = await loadDomains().catch(() => []);
    const d = domains.find((x) => x.name === DOMAIN);
    label = (d && (d.title || d.name)) || DOMAIN;
    // A tab with no content for this domain (tools/dashboard_tabs.py) is left
    // out of the nav; a deep link to it still opens it.
    const empty = new Set((d && d.empty_tabs) || []);
    // Keep at least one tab, so the router always has a first route.
    if (ROUTES.some((r) => !empty.has(r.id))) {
      HIDDEN = [...HIDDEN, ...ROUTES.filter((r) => empty.has(r.id))];
      ROUTES = ROUTES.filter((r) => !empty.has(r.id));
    }
  }
  const brand = document.getElementById("brand-name");
  if (brand) {
    brand.textContent = label;
    // The brand truncates in the one-row topbar; the tooltip keeps the full
    // name and says where the link goes.
    brand.closest(".brand")?.setAttribute("title", `${label}. Back to the list of domains`);
  }
  pageLabel = label;
}

window.addEventListener("hashchange", route);
initDomain()
  .catch((e) => console.error("failed to init domain", e))
  .then(() => {
    buildNav();
    route();
  });
