import { load, fmt, humanize, getDomain } from "../data.js";
import { papersByTriple, tripleKey } from "../evidence.js";
import {
  applyModules, isModuleNode, IMMUNE_PICK,
  parseArrowParam, entityLabel, fanSide,
} from "./graph-model.js";
import { buildAtlas, mountAtlas, esc } from "./atlas.js";
import { mountFan } from "./fan.js";

// The Graph tab. Two drawings over graph.json, never over claims.json:
//
// - No focus: the ATLAS MAP (atlas.js). The ~260 entities with the most
//   arrows, their strongest links, grouped into named neighbourhoods.
//   Click a node to focus it; click a link to open its strongest arrow.
// - A focus: the EVIDENCE FAN (fan.js). What acts on the entity (left) and
//   what it acts on (right), grouped by relation, sorted by papers per arrow.
//   Click an entity to move the focus; click a count or connector to open
//   the arrow.
//
// An arrow is one subject–relation–object triple; its paper count is the
// number of distinct paper keys behind it (evidence.js).
//
// The side panel is inspector.js (createInspector); it loads the claims
// itself. If its import fails, a minimal panel stands in.
//
// URL params (read on render; a focus change pushes a history entry, the rest replace it):
//   focus=<node id>   arrow=<s>|<r>|<o>   q=<search text>
//   modules=1|all|<gene set id>  (only for a domain whose meta.modules is set)
// Older params (papers, deg, edges, type, rel, layer) are ignored.
//
// Gene modules (modules.json, tools/build_modules.py): with the toggle on,
// every expression edge to a module gene folds into one arrow source ->
// module node (graph-model.js applyModules), in both drawings. A module node
// can be focused; its fan lists the sources that reach it and its gene set.

const CSS_HREF = new URL("./graph.css", import.meta.url).href;
function injectCSS() {
  const have = [...document.querySelectorAll('link[rel="stylesheet"]')].find((l) => l.href === CSS_HREF);
  if (have) return have.sheet ? Promise.resolve() : new Promise((r) => { have.addEventListener("load", r, { once: true }); setTimeout(r, 1500); });
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = CSS_HREF;
  const done = new Promise((r) => { link.onload = r; link.onerror = r; setTimeout(r, 1500); });
  document.head.appendChild(link);
  return done;
}

// The arrows of a list of edge rows ({source|subject, relation, target|object,
// claim_id|claim_ids}): {list (no self-loops), byKey, into, outOf}.
function arrowIndex(rows) {
  const byTriple = papersByTriple(rows);
  const list = [], byKey = new Map(), into = new Map(), outOf = new Map();
  for (const [k, papers] of byTriple) {
    const [s, r, o] = k.split("\t");
    const a = { s, r, o, n: papers.size, papers, k };
    byKey.set(k, a);
    if (s === o || !a.n) continue;
    list.push(a);
    (into.get(o) || into.set(o, []).get(o)).push(a);
    (outOf.get(s) || outOf.set(s, []).get(s)).push(a);
  }
  return { list, byKey, into, outOf };
}

// Number of distinct papers behind a list of arrows.
function paperCount(arrows) {
  const all = new Set();
  for (const a of arrows) for (const p of a.papers) all.add(p);
  return all.size;
}

// The panel of the last render: a new render (route change) ends it.
let lastPanel = null;

export async function render(root, params = {}) {
  if (lastPanel && lastPanel.destroy) { try { lastPanel.destroy(); } catch {} }
  lastPanel = null;
  const cssReady = injectCSS();
  const [graph, meta] = await Promise.all([load("graph"), load("meta").catch(() => ({}))]);
  const modBundle = meta.modules ? await load("modules").catch(() => null) : null;
  const tIndex0 = performance.now();
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
  const labelCache = new Map();
  const labelOf = (id) => {
    let L = labelCache.get(id);
    if (!L) labelCache.set(id, (L = entityLabel(nodeById.get(id) || { id })));
    return L;
  };
  const typeName = (id) => humanize((nodeById.get(id) || {}).type || "untyped");
  const base = arrowIndex(graph.edges);
  const relations = new Set(base.list.map((a) => a.r));
  const tIndex = performance.now() - tIndex0;

  // The module view of the same rows, built once, when first asked for.
  let modIdx = null, modView = null;
  const modPick = (v) => (!v || v === "0" ? "" : v === "1" ? IMMUNE_PICK : v === "all" ? "all" : v);
  const moduleIndex = (pick) => {
    if (modIdx && modIdx.pick === pick) return modIdx.idx;
    const so = graph.edges.map((e) => ({ subject: e.source, object: e.target, relation: e.relation, layer: e.layer, claim_id: e.claim_id, claim_ids: e.claim_ids }));
    modView = applyModules(so, modBundle, pick === "all" ? "" : pick);
    for (const n of modView.nodes) nodeById.set(n.id, n);
    modIdx = { pick, idx: arrowIndex(modView.edges) };
    return modIdx.idx;
  };

  const state = {
    focus: "",
    arrow: null,
    q: params.q || "",
    modules: modBundle ? modPick(params.modules) : "",
  };
  if (state.modules && state.modules !== IMMUNE_PICK && state.modules !== "all" && !modBundle.modules.some((m) => m.id === state.modules)) state.modules = IMMUNE_PICK;
  const idx = () => (state.modules ? moduleIndex(state.modules) : base);
  if (state.modules) idx();
  if (params.focus && nodeById.has(params.focus)) state.focus = params.focus;
  state.arrow = parseArrowParam(params.arrow, relations, (id) => nodeById.has(id));

  // --- shell ---
  root.innerHTML = `
    <div class="gx-bar">
      <button type="button" class="btn gx-back" hidden>← Back to map</button>
      <div class="gx-search">
        <input type="search" class="gx-q" placeholder="Find an entity…" aria-label="Find an entity" autocomplete="off"
          role="combobox" aria-expanded="false" aria-controls="gx-sugg" value="${esc(state.q)}"/>
        <ul class="gx-sugg" id="gx-sugg" role="listbox" hidden></ul>
      </div>
      ${modBundle ? `<label class="gx-toggle" title="Fold each expression edge to a module gene into one arrow to its gene module"><input type="checkbox" class="gx-mod"${state.modules ? " checked" : ""}/> Gene modules</label>` : ""}
      <p class="gx-cap"></p>
    </div>
    <div class="gx-wrap">
      <div class="gx-stage">
        <div class="gx-canvas"></div>
      </div>
      <aside class="gx-aside" aria-label="Details"></aside>
    </div>`;
  const canvas = root.querySelector(".gx-canvas");
  const aside = root.querySelector(".gx-aside");
  const cap = root.querySelector(".gx-cap");
  const back = root.querySelector(".gx-back");

  // --- panel ---
  // The panel gets a plain-text name: "GSK3B (mouse)", not the raw organism.
  const panelLabel = (id) => { const L = labelOf(id); return L.sub ? `${L.main} (${L.sub})` : L.main; };
  let panel = null;
  const onNavigate = (st) => {
    if (!st) return;
    if (st.arrow) {
      state.arrow = st.arrow;
      syncHash();
      if (state.focus) draw();
    } else if ("focus" in st) {
      setFocus(st.focus || "", true);
    }
  };
  try {
    const mod = await import("./inspector.js");
    panel = mod.createInspector(aside, { domain: getDomain(), graph, meta, papers: null, labelOf: panelLabel, onNavigate });
  } catch (err) {
    console.warn("graph: inspector.js is not available; a minimal panel stands in.", err);
    panel = fallbackPanel(aside, { graph, base, labelOf, typeName, onNavigate });
  }
  lastPanel = panel;
  const hubs = graph.nodes.slice().sort((a, b) => (b.degree || 0) - (a.degree || 0)).slice(0, 12).map((n) => n.id);
  try { panel.setHubs(hubs); } catch {}
  const showPanel = (what) => {
    try {
      if (what.focus && isModuleNode(what.focus)) panel.show({});
      else panel.show(what);
    } catch (err) { console.error("graph: panel.show failed", err); }
  };

  // --- drawing ---
  let mounted = null;
  const atlasCache = new Map();
  const timings = { index: tIndex };
  // Rows per side of the fan; "Show all" lifts the limit, a new focus resets it.
  let fanMax = { up: 20, down: 20 };

  function draw() {
    if (mounted) mounted.destroy();
    mounted = null;
    const I = idx();
    back.hidden = !state.focus;
    root.querySelector(".gx-wrap").classList.toggle("gx-focused", !!state.focus);
    if (state.focus) {
      const id = state.focus;
      const t0 = performance.now();
      const ins = I.into.get(id) || [], outs = I.outOf.get(id) || [];
      const deg = (x) => (nodeById.get(x) || {}).degree || 0;
      const up = fanSide(ins, "s", fanMax.up, deg), down = fanSide(outs, "o", fanMax.down, deg);
      const maxN = Math.max(1, ...[...up.groups, ...down.groups].flatMap((g) => g.rows.map((r) => r.n)));
      const node = nodeById.get(id) || { id };
      let module = null;
      if (isModuleNode(id) && node.module) {
        const inCorpus = (node.module.genes || []).filter((g) => nodeById.has(g)).length;
        module = { ...node.module, inCorpus };
      }
      const L = labelOf(id);
      const data = {
        id, label: L, typeName: isModuleNode(id) ? "gene module" : typeName(id),
        up, down, upPapers: paperCount(ins), downPapers: paperCount(outs),
        totalArrows: ins.length + outs.length, totalPapers: paperCount([...ins, ...outs]),
        maxN, module,
      };
      const prep = performance.now() - t0;
      const hl = state.arrow ? tripleKey(state.arrow.s, state.arrow.r, state.arrow.o) : "";
      mounted = mountFan(canvas, data, {
        labelOf, tripleKey, highlight: hl,
        expanded: { up: fanMax.up === Infinity, down: fanMax.down === Infinity },
        onFocus: (x) => setFocus(x),
        onArrow: (a) => openArrow(a),
        // "Show all" lifts the limit of one side; "Show fewer" puts it back.
        onMore: (side) => {
          const open = fanMax[side] !== Infinity;
          fanMax[side] = open ? Infinity : 20;
          const y = canvas.scrollTop;
          draw();
          canvas.scrollTop = open ? y : 0;
        },
      });
      timings.fan = prep + mounted.ms;
      const shown = (sd) => sd.groups.reduce((a, g) => a + g.rows.length, 0);
      const part = (sd) => (!sd.n ? "none" : sd.rest ? `the ${fmt(shown(sd))} strongest` : `all ${fmt(shown(sd))}`);
      const pl = (n, w) => `${fmt(n)} ${w}${n === 1 ? "" : "s"}`;
      cap.textContent = `${L.main}: ${pl(data.totalArrows, "arrow")} from ${pl(data.totalPapers, "paper")}. Showing ${part(up)} in and ${part(down)} out. Line width: arrows per relation.`;
    } else {
      const key = state.modules;
      let m = atlasCache.get(key);
      if (!m) {
        const arrows = I.list;
        m = buildAtlas(arrows, nodeById, labelOf);
        m.nArrows = arrows.length;
        atlasCache.set(key, m);
      }
      timings.atlas = m.timings;
      if (!m.V.length) {
        canvas.innerHTML = `<div class="gx-none">No arrows to show.</div>`;
      } else {
        const typeClass = typeClasses(m.V);
        const hl = state.arrow ? { a: state.arrow.s, b: state.arrow.o } : null;
        mounted = mountAtlas(canvas, m, {
          typeClass, typeName: (id) => (isModuleNode(id) ? "gene module" : typeName(id)), nodeById, labelOf, highlight: hl,
          onNode: (id) => setFocus(id),
          onArrow: (a) => openArrow(a),
        });
      }
      const hoods = m.commList.filter((c) => c.length >= 3).length;
      cap.textContent = `The ${fmt(m.V.length)} most connected of ${fmt(m.nEntities)} entities, ${fmt(m.nArrows)} arrows, ${fmt(hoods)} neighbourhoods. A line joins two entities that share arrows${m.bg && m.bg.n ? `. Faint dots: the other ${fmt(m.bg.n)} entities${m.bg.nOut ? ` (the outer ring: ${fmt(m.bg.nOut)} not linked to the map)` : ""}` : ""}. Click an entity to see its arrows.`;
    }
    cap.title = cap.textContent;
    root.dataset.timings = JSON.stringify(timings);
  }

  // Entity types ranked by count on the map take the seven quiet type hues.
  function typeClasses(ids) {
    const cnt = new Map();
    for (const id of ids) {
      const t = isModuleNode(id) ? "gene_module" : (nodeById.get(id) || {}).type || "untyped";
      if (t !== "untyped") cnt.set(t, (cnt.get(t) || 0) + 1);
    }
    const rank = new Map([...cnt].sort((a, b) => b[1] - a[1]).slice(0, 7).map(([t], i) => [t, i + 1]));
    return (id) => rank.get(isModuleNode(id) ? "gene_module" : (nodeById.get(id) || {}).type || "untyped") || 0;
  }

  function setFocus(id, fromPanel = false) {
    state.focus = id && nodeById.has(id) ? id : "";
    fanMax = { up: 20, down: 20 };
    state.arrow = null;
    syncHash(true);
    draw();
    canvas.scrollTop = 0;
    if (!fromPanel) showPanel(state.focus ? { focus: state.focus } : {});
  }

  function openArrow(a) {
    if (isModuleNode(a.o) || isModuleNode(a.s)) {
      // The panel knows graph.json arrows only; a module arrow opens the module.
      setFocus(isModuleNode(a.o) ? a.o : a.s);
      return;
    }
    state.arrow = a;
    syncHash();
    if (state.focus) draw();
    showPanel({ arrow: a });
  }

  // A focus change is a new history entry, so the browser Back button goes
  // from the fan back to the map (the router renders the old URL again).
  // Other changes (arrow, search text, modules) replace the current entry.
  function syncHash(push = false) {
    const p = new URLSearchParams();
    if (state.focus) p.set("focus", state.focus);
    if (state.arrow) p.set("arrow", `${state.arrow.s}|${state.arrow.r}|${state.arrow.o}`);
    if (state.q) p.set("q", state.q);
    if (state.modules) p.set("modules", state.modules === IMMUNE_PICK ? "1" : state.modules);
    const q = p.toString();
    const url = `#/graph${q ? "?" + q : ""}`;
    if (push && url !== location.hash) history.pushState(null, "", url);
    else history.replaceState(null, "", url);
  }

  back.addEventListener("click", () => setFocus(""));
  const modToggle = root.querySelector(".gx-mod");
  if (modToggle) {
    modToggle.addEventListener("change", () => {
      state.modules = modToggle.checked ? IMMUNE_PICK : "";
      if (!state.modules && isModuleNode(state.focus)) state.focus = "";
      buildSearchIndex();
      syncHash();
      draw();
    });
  }

  // --- search: type-ahead over entity names ---
  const input = root.querySelector(".gx-q");
  const sugg = root.querySelector(".gx-sugg");
  let searchIndex = [];
  function buildSearchIndex() {
    const nodes = graph.nodes.slice();
    if (state.modules && modView) nodes.push(...modView.nodes);
    searchIndex = nodes.map((n) => {
      const L = labelOf(n.id);
      return { id: n.id, main: L.main.toLowerCase(), full: `${n.id} ${L.full}`.toLowerCase(), deg: n.degree || 0 };
    });
  }
  buildSearchIndex();
  let hits = [], active = -1;
  function suggest() {
    const q = input.value.trim().toLowerCase();
    if (!q) { closeSugg(); return; }
    const out = [];
    for (const e of searchIndex) {
      const rank = e.main === q ? 0 : e.main.startsWith(q) ? 1 : e.full.includes(q) ? 2 : -1;
      if (rank >= 0) out.push([rank, e]);
    }
    out.sort((a, b) => a[0] - b[0] || b[1].deg - a[1].deg);
    hits = out.slice(0, 10).map((x) => x[1].id);
    active = hits.length ? 0 : -1;
    sugg.innerHTML = hits.length
      ? hits.map((id, i) => {
          const L = labelOf(id);
          const t = isModuleNode(id) ? "gene module" : typeName(id);
          return `<li role="option" id="gx-opt-${i}" data-id="${esc(id)}" aria-selected="${i === active}"><span class="gx-sname">${esc(L.main)}${L.sub ? ` <span class="gx-subtag">${esc(L.sub)}</span>` : ""}</span><span class="gx-stype">${esc(t)} · ${fmt((nodeById.get(id) || {}).degree || 0)}</span></li>`;
        }).join("")
      : `<li class="gx-snone">No entity matches.</li>`;
    sugg.hidden = false;
    input.setAttribute("aria-expanded", "true");
    if (active >= 0) input.setAttribute("aria-activedescendant", `gx-opt-${active}`);
  }
  function closeSugg() {
    sugg.hidden = true;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  }
  function choose(id) {
    closeSugg();
    input.value = "";
    state.q = "";
    setFocus(id);
  }
  function moveActive(d) {
    if (!hits.length) return;
    active = (active + d + hits.length) % hits.length;
    for (const [i, li] of [...sugg.querySelectorAll("li[data-id]")].entries()) li.setAttribute("aria-selected", String(i === active));
    input.setAttribute("aria-activedescendant", `gx-opt-${active}`);
  }
  input.addEventListener("input", () => {
    state.q = input.value.trim();
    syncHash();
    suggest();
  });
  input.addEventListener("focus", () => { if (input.value.trim()) suggest(); });
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "ArrowDown") { ev.preventDefault(); if (sugg.hidden) suggest(); else moveActive(1); }
    else if (ev.key === "ArrowUp") { ev.preventDefault(); moveActive(-1); }
    else if (ev.key === "Enter") {
      if (sugg.hidden) suggest();
      if (hits.length) { ev.preventDefault(); choose(hits[Math.max(0, active)]); }
    } else if (ev.key === "Escape") closeSugg();
  });
  sugg.addEventListener("mousedown", (ev) => {
    const li = ev.target.closest("li[data-id]");
    if (li) { ev.preventDefault(); choose(li.dataset.id); }
  });
  input.addEventListener("blur", () => setTimeout(closeSugg, 100));

  await cssReady;
  if (document.fonts && document.fonts.status !== "loaded") {
    // Label boxes are measured with the web font; wait for it briefly.
    await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 800))]);
  }
  if (!root.isConnected) return;
  syncHash();
  draw();
  if (state.arrow) showPanel({ arrow: state.arrow });
  else if (state.focus) showPanel({ focus: state.focus });
  else showPanel({});
}

// A stand-in for inspector.js: the arrow's paper keys, or the focus's
// counts, and the hubs as links. Same API (show, setHubs).
function fallbackPanel(el, { base, labelOf, typeName, onNavigate }) {
  let hubs = [];
  const btn = (id) => `<button type="button" class="gx-fp-link" data-focus="${esc(id)}">${esc(labelOf(id).main)}</button>`;
  el.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-focus]");
    if (b) onNavigate({ focus: b.dataset.focus });
  });
  return {
    setHubs(ids) { hubs = ids || []; },
    show(what = {}) {
      if (what.arrow) {
        const { s, r, o } = what.arrow;
        const a = base.byKey.get(tripleKey(s, r, o));
        const papers = a ? [...a.papers] : [];
        el.innerHTML = `<div class="gx-fp"><h3>${btn(s)} <span class="muted">${esc(r.replace(/_/g, " "))}</span> ${btn(o)}</h3>
          <p class="muted">${papers.length} paper${papers.length === 1 ? "" : "s"}: ${esc(papers.slice(0, 40).join(", "))}${papers.length > 40 ? "…" : ""}</p>
          <p><a href="#/claims?q=${encodeURIComponent(s)}">Search the claims for ${esc(labelOf(s).main)} →</a></p></div>`;
      } else if (what.focus) {
        const id = what.focus;
        const n = (base.into.get(id) || []).length + (base.outOf.get(id) || []).length;
        el.innerHTML = `<div class="gx-fp"><h3>${esc(labelOf(id).full)}</h3><p class="muted">${esc(typeName(id))} · ${n.toLocaleString()} arrows</p>
          <p><a href="#/claims?q=${encodeURIComponent(id)}">Search the claims for ${esc(labelOf(id).main)} →</a></p></div>`;
      } else {
        el.innerHTML = `<div class="gx-fp"><h3>Nothing selected</h3><p class="muted">Click an entity to see its evidence, or a line to open an arrow.</p>
          ${hubs.length ? `<p class="muted">Most connected:</p><p class="gx-fp-hubs">${hubs.map(btn).join(" ")}</p>` : ""}</div>`;
      }
    },
  };
}

