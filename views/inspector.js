// The side panel of the graph view ("inspector").
//
// createInspector(el, ctx) draws into `el` and returns {show, setHubs, destroy}.
// It shows one of three levels:
//   empty   one sentence and a few suggested entities;
//   entity  name, one meta line, the top partners on each side (by papers),
//           everything else behind "Show all" and "About";
//   arrow   the sentence "S relation O", its paper count, ONE lead evidence
//           card, then the other papers as one-line rows that open in place.
// The key number of an arrow is how many distinct papers support it
// (evidence.js paperKey: the claim id before the first colon).
//
// The panel keeps its own back stack (back button, breadcrumb, Esc) and a
// scroll position per level. It never touches location: the graph owns the
// URL, and the panel tells it about each user step with ctx.onNavigate.
// Every colour and the font family come from the style.css tokens, so light
// and dark themes both work. Type scale (inspector.css): 17px title, 14px
// body, 12px meta; weights 400 and 600.
import { loadFrom } from "../data.js";
import { paperKey, tripleKey, depthClass } from "../evidence.js";
import { relationLabel } from "./graph-model.js";
import { claimStore } from "./claim-store.js";

const TOP_ROWS = 5;
const HUBS_SHOWN = 6;
const CRUMBS_SHOWN = 3;
const NARROW = "(max-width: 899px)";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fmt = (n) => Number(n || 0).toLocaleString("en-US");
const plural = (n, w) => `${fmt(n)} ${w}${n === 1 ? "" : "s"}`;
const human = (s) => String(s || "").replace(/_/g, " ");

// A quote from a PDF: hard line breaks and "phosphory- ... lation" splits become flowing text.
export const flowQuote = (q) => String(q || "")
  .replace(/[\u0000-\u0009\u000b-\u001f\u007f�]/g, "")
  .replace(/(\w)-\s*\n\s*([a-z])/g, "$1$2")
  .replace(/(\w)-\s+\.\.\.\s+([a-z])/g, "$1$2")
  .replace(/\s*\n\s*/g, " ")
  .replace(/\s+\.\.\.\s+/g, " … ")
  .replace(/\s{2,}/g, " ")
  .trim();

// Short species words for the organism part of a label ("GSK3B (Mus musculus)").
const SPECIES = {
  "homo sapiens": "human", "mus musculus": "mouse", "rattus norvegicus": "rat", "danio rerio": "zebrafish",
  "drosophila melanogaster": "fly", "caenorhabditis elegans": "worm", "saccharomyces cerevisiae": "yeast",
  "xenopus laevis": "frog", "gallus gallus": "chicken", "sus scrofa": "pig", "bos taurus": "cow",
};

// "haeusler2018" -> "Haeusler 2018"; "smith2020a" -> "Smith 2020". Other keys stay as they are.
function citeName(key, p) {
  const m = String(key).match(/^([a-z][a-z_-]*?)[-_]?(\d{4})[a-z]?$/i);
  const year = (p && p.year) || (m && m[2]) || "";
  if (!m) return [key, (p && p.year && !String(key).includes(p.year)) ? p.year : ""].filter(Boolean).join(" ");
  const name = m[1].replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  return `${name} ${year}`.trim();
}
// "Current biology : CB" -> "Current biology".
const journalOf = (p) => String((p && p.journal) || "").replace(/\s*:\s*[A-Z][A-Za-z .]*$/, "").trim();
const doiHref = (p) => (p && p.doi ? `https://doi.org/${p.doi}` : (p && p.url) || "");

let cssLinked = false;
function linkCSS() {
  if (cssLinked) return;
  const href = new URL("./inspector.css", import.meta.url).href;
  cssLinked = true;
  if ([...document.querySelectorAll("link[rel=stylesheet]")].some((l) => l.href === href)) return;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  document.head.appendChild(link);
}

const ICON_BACK = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 3 5 8l5 5"/></svg>`;

export function createInspector(el, ctx) {
  linkCSS();
  const domain = ctx.domain;
  const meta = ctx.meta || {};

  // ---------------- index (once) ----------------
  const nodes = new Map((ctx.graph.nodes || []).map((n) => [n.id, n]));
  const triples = new Map(); // tripleKey -> {key,s,r,o,cids,papers:Set,quals:Map cid->[str],metrics:Set}
  const outBy = new Map();
  const inBy = new Map();
  for (const e of ctx.graph.edges || []) {
    const s = e.source ?? e.subject, o = e.target ?? e.object;
    const k = tripleKey(s, e.relation, o);
    let t = triples.get(k);
    if (!t) {
      t = { key: k, s, r: e.relation, o, cids: [], cidSet: new Set(), papers: new Set(), quals: new Map(), metrics: new Set() };
      triples.set(k, t);
      (outBy.get(s) || outBy.set(s, []).get(s)).push(t);
      (inBy.get(o) || inBy.set(o, []).get(o)).push(t);
    }
    const q = e.qualifiers || {};
    if (q.metric) t.metrics.add(String(q.metric));
    const parts = Object.keys(q).filter((k2) => k2 !== "metric" && q[k2]).map((k2) => (k2 === "conditions" ? String(q[k2]) : `${human(k2)} ${q[k2]}`));
    for (const cid of e.claim_ids || [e.claim_id]) {
      if (!cid) continue;
      if (!t.cidSet.has(cid)) { t.cidSet.add(cid); t.cids.push(cid); }
      t.papers.add(paperKey(cid));
      if (parts.length) (t.quals.get(cid) || t.quals.set(cid, []).get(cid)).push(...parts);
    }
  }
  const byPapers = (a, b) => b.papers.size - a.papers.size || b.cids.length - a.cids.length;
  for (const list of [...outBy.values(), ...inBy.values()]) list.sort(byPapers);

  // ---------------- names ----------------
  // "FOXO3 (Mus musculus)" -> {name: "FOXO3", tag: "mouse", full: "Mus musculus"}.
  const names = new Map();
  function nameOf(id) {
    if (names.has(id)) return names.get(id);
    const n = nodes.get(id);
    const raw = (n && n.label) || (ctx.labelOf && ctx.labelOf(id)) || id;
    let out = { name: raw, tag: "", full: "" };
    const m = raw.match(/^(.*?)\s*\(([^()]*)\)$/);
    if (n && n.label && m) {
      const full = m[2];
      const tag = /^ortholog group/.test(full) ? "species not stated" : SPECIES[full.toLowerCase()] || full;
      out = { name: m[1], tag, full };
    }
    names.set(id, out);
    return out;
  }
  const plainName = (id) => { const { name, tag } = nameOf(id); return tag ? `${name} (${tag})` : name; };
  const relText = (t) => human(relationLabel(t.r, [...t.metrics]));

  // ---------------- lazy data ----------------
  let papers = ctx.papers || null;
  let papersP = null;
  function needPapers() {
    if (papers || papersP) return;
    papersP = loadFrom(domain, "papers").then((p) => { papers = p || {}; }, () => { papers = {}; }).then(() => render());
  }
  const paperOf = (key) => (papers && papers[key]) || null;

  let store = null;
  let unProgress = null;
  const claimCache = new Map(); // cid -> claim | null
  const pending = new Map(); // triple key -> Promise
  function ensureStore() {
    if (store) return store;
    store = claimStore(domain);
    unProgress = store.onProgress(() => drawProgress());
    return store;
  }
  function needClaims(t) {
    if (pending.has(t.key)) return;
    const ids = t.cids.filter((c) => !claimCache.has(c));
    if (!ids.length) return;
    const p = ensureStore().get(ids).then((cs) => {
      ids.forEach((cid, i) => claimCache.set(cid, cs[i] || null));
    }, () => {
      ids.forEach((cid) => claimCache.set(cid, null));
      failed.add(t.key);
    }).then(() => {
      pending.delete(t.key);
      const top = stack[stack.length - 1];
      if (top && top.kind === "arrow" && top.key === t.key) render();
      drawProgress();
    });
    pending.set(t.key, p);
    drawProgress();
  }
  const failed = new Set();
  const claimsReady = (t) => t.cids.every((c) => claimCache.has(c));

  // ---------------- shell ----------------
  el.classList.add("ins");
  el.innerHTML = `
    <button type="button" class="ins-grab" title="Drag to resize, tap to fold" aria-label="Fold the panel" aria-expanded="true"></button>
    <div class="ins-bar">
      <button class="ins-back" type="button" title="Back (Esc)" aria-label="Back">${ICON_BACK}</button>
      <nav class="ins-crumbs" aria-label="Panel path"></nav>
      <div class="ins-progress" hidden><b></b></div>
    </div>
    <div class="ins-body"></div>`;
  const $back = el.querySelector(".ins-back");
  const $crumbs = el.querySelector(".ins-crumbs");
  const $prog = el.querySelector(".ins-progress");
  const $body = el.querySelector(".ins-body");
  const $grab = el.querySelector(".ins-grab");

  // "Loading claims… 40%" while the file downloads. A big domain (signaling:
  // 76 MB gzipped) can take many seconds, so the text shows that it moves.
  function waitText() {
    const p = store && !store.done ? store.progress : null;
    return typeof p === "number" && p > 0 && p < 1 ? `Loading claims… ${Math.round(p * 100)}%` : "Loading claims…";
  }
  function drawProgress() {
    const busy = pending.size > 0 && store && !store.done;
    $prog.hidden = !busy;
    if (busy) {
      const p = store.progress;
      $prog.classList.toggle("ins-indet", p === null);
      $prog.firstElementChild.style.width = p === null ? "" : `${Math.round(Math.max(0.04, p) * 100)}%`;
      const txt = waitText();
      for (const w of $body.querySelectorAll(".ins-wait")) if (w.textContent !== txt) w.textContent = txt;
    }
  }

  // ---------------- navigation ----------------
  let stack = []; // [{kind:"empty"} | {kind:"entity", id} | {kind:"arrow", key}], each with .scroll and .ui
  let hubs = null;
  const levelKey = (lv) => (lv.kind === "entity" ? `n:${lv.id}` : lv.kind === "arrow" ? `e:${lv.key}` : "empty");
  function levelOf(state) {
    state = state || {};
    if (state.arrow) {
      const { s, r, o } = state.arrow;
      return { kind: "arrow", key: tripleKey(s, r, o), s, r, o };
    }
    if (state.focus) return { kind: "entity", id: state.focus };
    return { kind: "empty" };
  }
  function stateOf(lv) {
    if (!lv || lv.kind === "empty") return { focus: "" };
    if (lv.kind === "entity") return { focus: lv.id };
    const t = triples.get(lv.key);
    return { arrow: t ? { s: t.s, r: t.r, o: t.o } : { s: lv.s, r: lv.r, o: lv.o } };
  }
  function saveScroll() {
    const top = stack[stack.length - 1];
    if (top) top.scroll = $body.scrollTop;
  }
  function push(lv) {
    const top = stack[stack.length - 1];
    if (top && levelKey(top) === levelKey(lv)) return false;
    saveScroll();
    // An empty level under another level adds nothing to go back to.
    if (top && top.kind === "empty") {
      stack.pop();
      const under = stack[stack.length - 1];
      if (under && levelKey(under) === levelKey(lv)) { render(under.scroll || 0); return true; }
    }
    stack.push({ ...lv, scroll: 0, ui: { expand: {}, filter: {}, open: new Set(), moreClaims: new Set() } });
    if (stack.length > 60) stack.splice(0, stack.length - 60);
    render(0);
    return true;
  }
  function userGo(state) {
    if (push(levelOf(state))) notify();
  }
  function notify() {
    if (typeof ctx.onNavigate === "function") ctx.onNavigate(stateOf(stack[stack.length - 1]));
  }
  function back() {
    if (stack.length < 2) return false;
    stack.pop();
    render(stack[stack.length - 1].scroll || 0);
    notify();
    return true;
  }
  function jumpTo(i) {
    if (i < 0 || i >= stack.length - 1) return;
    stack.length = i + 1;
    render(stack[i].scroll || 0);
    notify();
  }

  function crumbLabel(lv) {
    if (lv.kind === "entity") return nameOf(lv.id).name;
    if (lv.kind === "arrow") {
      const t = triples.get(lv.key);
      return t ? `${nameOf(t.s).name} ${human(t.r)} ${nameOf(t.o).name}` : "Arrow";
    }
    return "Start";
  }
  function renderBar() {
    $back.disabled = stack.length < 2;
    const levels = stack.map((lv, i) => ({ lv, i })).filter((x) => x.lv.kind !== "empty");
    const shown = levels.slice(-CRUMBS_SHOWN);
    // With nothing selected the bar still says what to do (it is all a folded sheet shows).
    if (!shown.length) { $crumbs.innerHTML = `<span class="ins-cur ins-hint">Select an entity on the map</span>`; return; }
    $crumbs.innerHTML = shown.map(({ lv, i }, j) => {
      const lbl = esc(crumbLabel(lv));
      const sep = j ? `<span class="ins-sep" aria-hidden="true">/</span>` : "";
      return i === stack.length - 1
        ? `${sep}<span class="ins-cur" title="${lbl}">${lbl}</span>`
        : `${sep}<button type="button" data-crumb="${i}" title="${lbl}">${lbl}</button>`;
    }).join("");
  }

  // ---------------- views ----------------
  function render(scrollTop = null) {
    const keep = scrollTop === null ? $body.scrollTop : scrollTop;
    renderBar();
    const top = stack[stack.length - 1] || { kind: "empty" };
    el.classList.toggle("ins-is-empty", top.kind === "empty");
    el.classList.toggle("ins-is-entity", top.kind === "entity");
    if (top.kind === "entity") $body.innerHTML = entityView(top);
    else if (top.kind === "arrow") $body.innerHTML = arrowView(top);
    else $body.innerHTML = emptyView();
    $body.scrollTop = keep;
    drawProgress();
  }

  function emptyView() {
    let ids = (hubs || []).filter((id) => nodes.has(id));
    if (!ids.length) {
      ids = [...nodes.values()].filter((n) => n.type !== "untyped").sort((a, b) => (b.degree || 0) - (a.degree || 0)).map((n) => n.id);
    }
    const links = ids.slice(0, HUBS_SHOWN).map((id) => `<li><button type="button" class="ins-link" data-node="${esc(id)}">${esc(plainName(id))}</button></li>`).join("");
    return `<div class="ins-sec ins-empty">
      <p>Select an entity on the map, or search.</p>
      ${links ? `<ul class="ins-hubs">${links}</ul>` : ""}
    </div>`;
  }

  // One partner row: "inhibits GSK3B ........ 12 papers" (outgoing) or "PDK1 activates" (incoming).
  function rowHTML(t, side, showTag) {
    const partner = t[side];
    const { name, tag, full } = nameOf(partner);
    const nm = `<span class="ins-nm">${esc(name)}</span>${showTag && tag ? ` <span class="ins-tag" title="${esc(full)}">${esc(tag)}</span>` : ""}`;
    const rel = `<span class="ins-rel">${esc(relText(t))}</span>`;
    const np = t.papers.size;
    const title = `${plainName(t.s)} ${relText(t)} ${plainName(t.o)}: ${plural(np, "paper")}, ${plural(t.cids.length, "claim")}`;
    return `<li><button type="button" class="ins-row" data-arrow="${esc(t.key)}" title="${esc(title)}">
      <span class="ins-row-t">${side === "o" ? `${rel} ${nm}` : `${nm} ${rel}`}</span>
      <span class="ins-count" data-d="${depthClass(np)}">${plural(np, "paper")}</span>
    </button></li>`;
  }
  // A species tag only where two rows would otherwise read the same.
  function rowsHTML(list, side) {
    const seen = new Map();
    for (const t of list) { const k = `${nameOf(t[side]).name}\t${t.r}`; seen.set(k, (seen.get(k) || 0) + 1); }
    return list.map((t) => rowHTML(t, side, seen.get(`${nameOf(t[side]).name}\t${t.r}`) > 1)).join("");
  }
  function sideHTML(lv, list, side, title) {
    if (!list.length) return "";
    const ui = lv.ui;
    const open = !!ui.expand[side];
    const f = (ui.filter[side] || "").trim().toLowerCase();
    let rows = list;
    if (open && f) rows = list.filter((t) => plainName(t[side]).toLowerCase().includes(f) || relText(t).toLowerCase().includes(f));
    if (!open) rows = list.slice(0, TOP_ROWS);
    return `<section class="ins-sec ins-side" data-side="${side}">
      <h3 class="ins-h">${esc(title)}</h3>
      ${open && list.length > TOP_ROWS ? `<input class="ins-filter" type="search" data-filter="${side}" placeholder="Filter ${fmt(list.length)} rows" aria-label="Filter" value="${esc(ui.filter[side] || "")}">` : ""}
      <ul class="ins-rows" data-rows="${side}">${rowsHTML(rows, side) || `<li class="ins-none">No match.</li>`}</ul>
      ${list.length > TOP_ROWS ? `<button type="button" class="ins-link ins-more" data-expand="${side}">${open ? "Show fewer" : `Show all ${fmt(list.length)}`}</button>` : ""}
    </section>`;
  }

  function entityView(lv) {
    const n = nodes.get(lv.id) || { id: lv.id };
    const outs = outBy.get(lv.id) || [];
    const ins = inBy.get(lv.id) || [];
    const { name, full } = nameOf(lv.id);
    // Counted as the Graph tab's fan counts them: distinct arrows to or from
    // other entities (an arrow from the entity to itself is left out).
    const linked = [...outs, ...ins].filter((t) => t.s !== t.o);
    const nArrows = linked.length;
    const ps = new Set();
    for (const t of linked) for (const p of t.papers) ps.add(p);
    const nPapers = ps.size;
    const metaLine = [n.type && n.type !== "untyped" ? human(n.type) : "", full, plural(nPapers, "paper"), plural(nArrows, "arrow")].filter(Boolean).join(" · ");
    const o = n.origin;
    const origin = o ? `<p>Introduced by ${o.url ? `<a href="${esc(o.url)}" target="_blank" rel="noopener">${esc(o.display || o.key)}</a>` : esc(o.display || o.key)}${o.basis ? `: ${esc(o.basis)}` : ""}</p>` : "";
    const nClaims = new Set([...outs, ...ins].flatMap((t) => t.cids)).size;
    // The Claims search matches text, so its link gets the name, not the node id ("GSK3B@orth").
    return `<header class="ins-sec ins-head">
        <h2 class="ins-title">${esc(name)}</h2>
        <p class="ins-meta">${esc(metaLine)}</p>
      </header>
      ${sideHTML(lv, outs, "o", `What ${name} acts on`)}
      ${sideHTML(lv, ins, "s", `What acts on ${name}`)}
      ${!outs.length && !ins.length ? `<div class="ins-sec"><p class="ins-meta">No arrows in this map.</p></div>` : ""}
      <details class="ins-sec ins-about"${lv.ui.about ? " open" : ""}>
        <summary>About</summary>
        <div class="ins-about-b">
          ${origin}
          <p class="ins-meta">${esc(plural(nClaims, "claim"))} name ${esc(name)} in an arrow. Node id: ${esc(lv.id)}</p>          <p><a href="#/claims?q=${encodeURIComponent(name)}">Search all claims for ${esc(name)}</a></p>
        </div>
      </details>`;
  }

  // The lead claim: a supported claim with a quote and an experiment, then the shortest text.
  function claimScore(c) {
    if (!c) return -1;
    const ex = c.experiment || {};
    const hasExp = ["system", "perturbation", "measurement"].some((k) => ex[k]);
    const hasQ = (c.quotes || []).some((q) => q && q.quote);
    return (!c.verdict || c.verdict === "supported" ? 4 : 0) + (hasQ ? 2 : 0) + (hasExp ? 1 : 0);
  }
  function bestClaim(cids) {
    let best = null, bs = -2;
    for (const cid of cids) {
      const c = claimCache.get(cid);
      if (!c) continue;
      const s = claimScore(c);
      if (s > bs || (s === bs && String(c.text || "").length < String(best.text || "").length)) { best = c; bs = s; }
    }
    return best;
  }

  // Numbers with a numeral: "SEG 0.826". Words ("three") say little on one line.
  // A value the claim text already states is left out.
  function numbersOf(c) {
    const text = String(c.text || "");
    return (c.numbers || []).filter((v) => v && v.value !== null && v.value !== undefined && /\d/.test(String(v.value)) && !text.includes(String(v.value)))
      .slice(0, 3).map((v) => `${v.quantity ? `${v.quantity} ` : ""}${v.value}${v.unit ? ` ${v.unit}` : ""}`);
  }
  // A qualifier that only repeats the experiment ("in HEK293T cells" after
  // "HEK293T cells") is left out: every word of 3+ letters is already there.
  const words = (s) => String(s).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && w !== "and" && w !== "the");
  function expLine(c, t) {
    const ex = c.experiment || {};
    const parts = [ex.system, ex.perturbation && !/^observational$/i.test(ex.perturbation) ? ex.perturbation : "", ex.measurement]
      .map((x) => String(x || "").trim()).filter(Boolean);
    const have = new Set(words(parts.join(" ")));
    const quals = [...new Set(t.quals.get(c.id) || [])].filter((q) => { const w = words(q); return !w.length || !w.every((x) => have.has(x)); });
    return [...parts, ...quals, ...numbersOf(c)].join(" · ");
  }

  // One evidence card. `src` is the source line ("lead": cite + journal; "title": the paper title).
  function cardHTML(c, t, key, cids, src, ui) {
    const p = paperOf(key);
    const exp = expLine(c, t);
    const q = (c.quotes || []).find((x) => x && x.quote);
    const flag = c.verdict && c.verdict !== "supported"
      ? `<p class="ins-flag" title="${esc(c.verdict_note || "")}">Checker verdict: ${esc(c.verdict)}${c.verdict_note ? `. ${esc(c.verdict_note)}` : ""}</p>` : "";
    const href = doiHref(p);
    const srcText = src === "title" ? [(p && p.title) || key, journalOf(p)].filter(Boolean).join(" · ") : [citeName(key, p), journalOf(p)].filter(Boolean).join(" · ");
    const srcHTML = href ? `<a href="${esc(href)}" target="_blank" rel="noopener" title="${esc((p && p.title) || "")}">${esc(srcText)}</a>` : esc(srcText);
    const others = cids.filter((x) => x !== c.id);
    const more = ui.moreClaims.has(key);
    const extra = more ? others.map((cid) => claimCache.get(cid)).filter(Boolean).map((o) => `<div class="ins-extra">
        <p class="ins-ctext">${esc(o.text)}</p>
        ${expLine(o, t) ? `<p class="ins-exp">${esc(expLine(o, t))}</p>` : ""}
      </div>`).join("") : "";
    return `<article class="ins-card">
      ${flag}
      <p class="ins-ctext">${esc(c.text)}</p>
      ${exp ? `<p class="ins-exp">${esc(exp)}</p>` : ""}
      ${q ? `<blockquote class="ins-quote">${esc(flowQuote(q.quote))}${q.page != null && q.page !== "" ? ` <span class="ins-pg">p.&nbsp;${esc(q.page)}</span>` : ""}</blockquote>` : ""}
      <p class="ins-src">${srcHTML}</p>
      ${extra}
      <div class="ins-acts">
        <button type="button" class="ins-link" data-copy="${esc(key)}" data-cid="${esc(c.id)}">Copy evidence</button>
        <a class="ins-link" href="#/claims?claim=${encodeURIComponent(c.id)}">Open in Claims</a>
        ${others.length ? `<button type="button" class="ins-link" data-moreclaims="${esc(key)}">${more ? "Fewer claims" : `${plural(others.length, "more claim")} from this paper`}</button>` : ""}
      </div>
    </article>`;
  }

  function arrowView(lv) {
    const t = triples.get(lv.key);
    if (!t) {
      return `<div class="ins-sec"><p>This arrow is not in the map.</p></div>`;
    }
    needPapers();
    needClaims(t);
    const ui = lv.ui;
    const np = t.papers.size;
    const byPaper = new Map();
    for (const cid of t.cids) { const k = paperKey(cid); (byPaper.get(k) || byPaper.set(k, []).get(k)).push(cid); }
    const end = (id) => {
      const { name, full } = nameOf(id);
      return `<button type="button" class="ins-end" data-node="${esc(id)}" title="Open ${esc(plainName(id))}${full ? ` (${esc(full)})` : ""}">${esc(name)}</button>`;
    };
    const tags = [t.s, t.o].filter((id, i, a) => a.indexOf(id) === i).map((id) => nameOf(id)).filter((x) => x.tag && x.tag !== "species not stated").map((x) => `${x.name}: ${x.tag}`);
    const metaLine = [plural(np, "paper"), plural(t.cids.length, "claim"), ...tags].join(" · ");

    // Lead card, chosen once the claims are in.
    let lead = "", leadKey = null;
    const ready = claimsReady(t);
    if (ready) {
      const c = bestClaim(t.cids);
      if (c) {
        leadKey = paperKey(c.id);
        lead = cardHTML(c, t, leadKey, byPaper.get(leadKey) || [c.id], "lead", ui);
      } else {
        lead = `<p class="ins-meta">${failed.has(t.key) ? "The claims could not be loaded." : "No claim text for this arrow."}</p>`;
      }
    } else {
      lead = `<p class="ins-meta ins-wait">${waitText()}</p>`;
    }

    const year = (k) => String((paperOf(k) || {}).year || (String(k).match(/(\d{4})[a-z]?$/) || [])[1] || "");
    const rest = [...byPaper.keys()].filter((k) => k !== leadKey)
      .sort((a, b) => year(b).localeCompare(year(a)) || a.localeCompare(b));
    const restHTML = rest.map((k) => {
      const p = paperOf(k);
      const open = ui.open.has(k);
      const head = citeName(k, p);
      const tip = [head, journalOf(p), p && p.title].filter(Boolean).join(" · ");
      let body = "";
      if (open) {
        const c = ready ? bestClaim(byPaper.get(k)) : null;
        body = c ? cardHTML(c, t, k, byPaper.get(k), "title", ui) : (ready ? `<p class="ins-meta">No claim text.</p>` : `<p class="ins-meta ins-wait">${waitText()}</p>`);
      }
      return `<li class="${open ? "ins-open" : ""}">
        <button type="button" class="ins-prow" data-paper="${esc(k)}" aria-expanded="${open}" title="${esc(tip)}">
          <span class="ins-pa">${esc(head)}</span>${p && p.title ? `<span class="ins-pt">${esc(p.title)}</span>` : ""}
        </button>${body}</li>`;
    }).join("");

    // Other arrows between the same two entities, either way round.
    const also = [...(outBy.get(t.s) || []).filter((x) => x.o === t.o), ...(t.s === t.o ? [] : (outBy.get(t.o) || []).filter((x) => x.o === t.s))]
      .filter((x) => x.key !== t.key).sort(byPapers);
    // Same row look as the entity view; the reverse direction reads as a full sentence.
    const alsoHTML = also.map((x) => {
      const txt = x.s === t.s ? `<span class="ins-rel">${esc(relText(x))}</span> ${esc(nameOf(x.o).name)}`
        : `${esc(nameOf(x.s).name)} <span class="ins-rel">${esc(relText(x))}</span> ${esc(nameOf(x.o).name)}`;
      return `<li><button type="button" class="ins-row" data-arrow="${esc(x.key)}">
        <span class="ins-row-t">${txt}</span><span class="ins-count" data-d="${depthClass(x.papers.size)}">${plural(x.papers.size, "paper")}</span>
      </button></li>`;
    }).join("");

    return `<header class="ins-sec ins-head">
        <h2 class="ins-title">${end(t.s)} <span class="ins-verb">${esc(relText(t))}</span> ${end(t.o)}</h2>
        <p class="ins-meta">${esc(metaLine)}</p>
      </header>
      <div class="ins-sec ins-lead">${lead}</div>
      ${rest.length ? `<section class="ins-sec ins-papers">
        <h3 class="ins-h">${plural(rest.length, leadKey ? "more paper" : "paper")}</h3>
        <ul class="ins-plist">${restHTML}</ul>
      </section>` : ""}
      ${alsoHTML ? `<section class="ins-sec ins-also">
        <h3 class="ins-h">Other arrows between ${esc(nameOf(t.s).name)} and ${esc(nameOf(t.o).name)}</h3>
        <ul class="ins-rows">${alsoHTML}</ul>
      </section>` : ""}`;
  }

  // ---------------- copy ----------------
  function evidenceText(t, key) {
    const p = paperOf(key);
    const lines = [`${plainName(t.s)} ${relText(t)} ${plainName(t.o)}`, ""];
    for (const cid of t.cids.filter((c) => paperKey(c) === key)) {
      const c = claimCache.get(cid);
      if (!c) continue;
      lines.push(`Claim: ${c.text}${c.verdict && c.verdict !== "supported" ? ` [checker verdict: ${c.verdict}]` : ""}`);
      const exp = expLine(c, t);
      if (exp) lines.push(`Experiment: ${exp}`);
      const q = (c.quotes || []).find((x) => x && x.quote);
      if (q) lines.push(`Quote: "${flowQuote(q.quote)}"${q.page != null ? ` (p. ${q.page})` : ""}`);
      lines.push("");
    }
    const src = p ? [citeName(key, p), p.title, journalOf(p), doiHref(p)].filter(Boolean).join(". ") : key;
    lines.push(`Source: ${src}`);
    return lines.join("\n");
  }
  // The Clipboard API, else the old execCommand path (http pages, old
  // browsers). The fallback textarea sits off screen, and focus goes back to
  // the button, so neither the page nor the keyboard user jumps.
  async function copyText(s, btn) {
    try { await navigator.clipboard.writeText(s); return true; } catch {
      const ta = document.createElement("textarea");
      ta.value = s;
      ta.setAttribute("readonly", "");
      ta.style.cssText = "position:fixed;top:0;left:-9999px;opacity:0";
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand("copy"); } catch { ok = false; }
      ta.remove();
      if (btn && btn.isConnected) btn.focus({ preventScroll: true });
      return ok;
    }
  }

  // ---------------- events ----------------
  // render() redraws the body, so a clicked toggle is a new element: focus it
  // again, or a keyboard user is sent back to the top of the page.
  function refocus(attr, val) {
    const hit = [...$body.querySelectorAll(`[data-${attr}]`)].find((x) => x.dataset[attr] === val);
    if (hit) hit.focus({ preventScroll: true });
  }
  function onClick(ev) {
    const b = ev.target.closest("button, summary");
    if (!b || !el.contains(b)) return;
    const top = stack[stack.length - 1];
    const ui = top && top.ui;
    const d = b.dataset;
    if (b.tagName === "SUMMARY") { if (ui) ui.about = !b.parentElement.open; return; }
    if (b === $back) { back(); return; }
    if (d.crumb !== undefined) { jumpTo(+d.crumb); return; }
    if (d.node) { userGo({ focus: d.node }); return; }
    if (d.arrow) {
      const t = triples.get(d.arrow);
      if (t) userGo({ arrow: { s: t.s, r: t.r, o: t.o } });
      return;
    }
    if (!ui) return;
    if (d.expand) {
      const was = !!ui.expand[d.expand];
      ui.expand[d.expand] = !was;
      render();
      if (!was) { const inp = $body.querySelector(`[data-filter="${d.expand}"]`); if (inp) inp.focus({ preventScroll: true }); else refocus("expand", d.expand); }
      else refocus("expand", d.expand);
      return;
    }
    if (d.paper) { ui.open.has(d.paper) ? ui.open.delete(d.paper) : ui.open.add(d.paper); render(); refocus("paper", d.paper); return; }
    if (d.moreclaims) { ui.moreClaims.has(d.moreclaims) ? ui.moreClaims.delete(d.moreclaims) : ui.moreClaims.add(d.moreclaims); render(); refocus("moreclaims", d.moreclaims); return; }
    if (d.copy) {
      const t = triples.get(top.key);
      if (!t) return;
      copyText(evidenceText(t, d.copy), b).then((ok) => {
        b.textContent = ok ? "Copied" : "Copy blocked by the browser";
        setTimeout(() => { if (b.isConnected) b.textContent = "Copy evidence"; }, ok ? 1600 : 4000);
      });
    }
  }
  // The filter redraws only its list, so the input keeps focus and caret.
  function onInput(ev) {
    const inp = ev.target;
    if (!inp.dataset || !inp.dataset.filter) return;
    const top = stack[stack.length - 1];
    if (!top || top.kind !== "entity") return;
    const side = inp.dataset.filter;
    top.ui.filter[side] = inp.value;
    const list = side === "o" ? outBy.get(top.id) || [] : inBy.get(top.id) || [];
    const f = inp.value.trim().toLowerCase();
    const rows = f ? list.filter((t) => plainName(t[side]).toLowerCase().includes(f) || relText(t).toLowerCase().includes(f)) : list;
    const ul = $body.querySelector(`[data-rows="${side}"]`);
    if (ul) ul.innerHTML = rowsHTML(rows, side) || `<li class="ins-none">No match.</li>`;
  }
  // Esc: clear a filter first, then go back one level. Only when the key is
  // not meant for another input, and only when there is a level to go back to.
  function onKey(ev) {
    if (ev.key !== "Escape" || ev.defaultPrevented) return;
    const tgt = ev.target;
    const inPanel = tgt instanceof Node && el.contains(tgt);
    if (tgt && tgt.matches && tgt.matches("input, textarea, select, [contenteditable]")) {
      if (!inPanel) return;
      if (tgt.value) { tgt.value = ""; tgt.dispatchEvent(new Event("input", { bubbles: true })); ev.preventDefault(); return; }
    }
    if (back()) ev.preventDefault();
  }
  // The bottom sheet (narrow screens): tap the handle to fold or unfold it,
  // or drag it to any height. A drag that ends low folds the sheet.
  function setMin(min) {
    el.classList.toggle("ins-min", min);
    el.style.height = "";
    $grab.setAttribute("aria-expanded", String(!min));
    $grab.setAttribute("aria-label", min ? "Unfold the panel" : "Fold the panel");
  }
  let drag = null;
  const onGrab = () => { if (drag && drag.moved) return; setMin(!el.classList.contains("ins-min")); };
  const onDown = (ev) => {
    if (ev.button !== 0) return;
    drag = { y: ev.clientY, h: el.getBoundingClientRect().height, moved: false };
    try { $grab.setPointerCapture(ev.pointerId); } catch { /* the drag still works while the pointer stays on the handle */ }
  };
  const onMove = (ev) => {
    if (!drag) return;
    const dy = ev.clientY - drag.y;
    if (!drag.moved && Math.abs(dy) < 6) return;
    drag.moved = true;
    el.classList.add("ins-drag");
    el.style.height = `${Math.max(56, Math.min(window.innerHeight * 0.92, drag.h - dy))}px`;
  };
  const onUp = () => {
    if (!drag) return;
    el.classList.remove("ins-drag");
    if (drag.moved) {
      const h = el.getBoundingClientRect().height;
      if (h < 140) setMin(true);
      else { el.classList.remove("ins-min"); $grab.setAttribute("aria-expanded", "true"); $grab.setAttribute("aria-label", "Fold the panel"); }
    }
    // The click that follows a drag must not fold the sheet.
    setTimeout(() => { drag = null; }, 0);
  };
  el.addEventListener("click", onClick);
  el.addEventListener("input", onInput);
  $grab.addEventListener("click", onGrab);
  $grab.addEventListener("pointerdown", onDown);
  $grab.addEventListener("pointermove", onMove);
  $grab.addEventListener("pointerup", onUp);
  $grab.addEventListener("pointercancel", onUp);
  document.addEventListener("keydown", onKey);
  const scrollKeep = () => saveScroll();
  $body.addEventListener("scroll", scrollKeep, { passive: true });

  // Start the claims download when the browser is idle, so the first arrow opens faster.
  const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 1500));
  const cancelIdle = window.cancelIdleCallback || clearTimeout;
  // Not with Save-Data on: the file of a big domain is tens of MB.
  const conn = navigator.connection || {};
  const idleId = conn.saveData ? 0 : idle(() => ensureStore());

  render(0);
  // On a narrow screen the sheet starts folded, so it does not hide the atlas;
  // a selection on the map unfolds it (show), and a return to the map folds it.
  const narrow = () => !!(window.matchMedia && window.matchMedia(NARROW).matches);
  if (narrow()) setMin(true);

  return {
    show(state) {
      const lv = levelOf(state);
      if (lv.kind === "empty" && narrow()) setMin(true);
      if (lv.kind === "empty" && stack.length && stack[stack.length - 1].kind === "empty") return;
      // A narrow screen opens the sheet again when the map selects something.
      if (lv.kind !== "empty" && narrow() && el.classList.contains("ins-min")) setMin(false);
      push(lv);
    },
    setHubs(ids) {
      hubs = Array.isArray(ids) ? ids.slice() : null;
      const top = stack[stack.length - 1];
      if (!top || top.kind === "empty") render();
    },
    destroy() {
      cancelIdle(idleId);
      el.removeEventListener("click", onClick);
      el.removeEventListener("input", onInput);
      $grab.removeEventListener("click", onGrab);
      $grab.removeEventListener("pointerdown", onDown);
      $grab.removeEventListener("pointermove", onMove);
      $grab.removeEventListener("pointerup", onUp);
      $grab.removeEventListener("pointercancel", onUp);
      $body.removeEventListener("scroll", scrollKeep);
      document.removeEventListener("keydown", onKey);
      if (unProgress) unProgress();
      el.classList.remove("ins", "ins-is-empty", "ins-is-entity", "ins-min", "ins-drag");
      el.style.height = "";
      el.innerHTML = "";
    },
  };
}
