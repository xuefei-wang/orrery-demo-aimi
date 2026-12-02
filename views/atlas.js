// The atlas map of the Graph tab: the most connected entities of a domain,
// grouped into named neighbourhoods (Louvain communities) by shared
// evidence.
//
// buildAtlas() is the claims-free model (selection, communities, layout);
// mountAtlas() draws it into an element as one SVG and owns zoom, pan,
// hover, and clicks. A redraw rebuilds the SVG string: ~260 nodes and
// ~800 links, a few ms, so hover and zoom stay simple.
import { louvain, convexHull, boxesOverlap, rng } from "./graph-model.js";

export const esc = (s) =>
  String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

// Text width in px, measured with the page's own font, so label boxes are
// true boxes (an estimate per character let long caps labels collide).
let measureCtx = null;
let sansFamily = "";
export function textWidth(str, size, weight = 400, opts = {}) {
  if (!measureCtx) measureCtx = document.createElement("canvas").getContext("2d");
  if (!sansFamily) sansFamily = getComputedStyle(document.documentElement).getPropertyValue("--sans").trim() || "system-ui, sans-serif";
  const family = opts.family || sansFamily;
  const font = `${opts.italic ? "italic " : ""}${weight} ${size}px ${family}`;
  const key = `${font}\u0000${str}`;
  let w = widthCache.get(key);
  if (w === undefined) {
    if (measureCtx.font !== font) measureCtx.font = font;
    w = measureCtx.measureText(String(str)).width;
    if (widthCache.size > 20000) widthCache.clear();
    widthCache.set(key, w);
  }
  return w;
}
const widthCache = new Map();
// A width measured before the web font arrived is wrong; start over then.
if (typeof document !== "undefined" && document.fonts) document.fonts.addEventListener?.("loadingdone", () => widthCache.clear());
export const serifFamily = () =>
  getComputedStyle(document.documentElement).getPropertyValue("--serif").trim() || "Georgia, serif";

// Clip `str` so it fits `maxW` px at the given font; "…" marks a cut.
export function clipToWidth(str, maxW, size, weight = 400, opts = {}) {
  str = String(str);
  if (textWidth(str, size, weight, opts) <= maxW) return str;
  let lo = 1, hi = str.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (textWidth(str.slice(0, mid).trimEnd() + "…", size, weight, opts) <= maxW) lo = mid;
    else hi = mid - 1;
  }
  return str.slice(0, lo).trimEnd() + "…";
}

const clipChars = (s, k) => (s.length > k ? s.slice(0, k - 1).trimEnd() + "…" : s);

// The model. `arrows`: the arrows that pass the evidence filter, each
// {s, r, o, n, papers}. Picks the N entities with the most such arrows,
// joins each pair of them into one link (papers = the union over every
// relation between the two), keeps each entity's K strongest links, drops
// components of fewer than 3 entities (unless nothing else is left), and
// runs communities and a force layout to convergence.
export function buildAtlas(arrows, nodeById, labelOf, { N = 260, K = 4 } = {}) {
  const t0 = performance.now();
  const fdeg = new Map();
  for (const a of arrows) {
    fdeg.set(a.s, (fdeg.get(a.s) || 0) + 1);
    fdeg.set(a.o, (fdeg.get(a.o) || 0) + 1);
  }
  const deg = (id) => fdeg.get(id) || 0;
  const fullDeg = (id) => (nodeById.get(id) || {}).degree || 0;
  const top = [...fdeg.keys()]
    .sort((a, b) => deg(b) - deg(a) || fullDeg(b) - fullDeg(a) || (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, N);
  const keep = new Set(top);
  const pm = new Map();
  for (const a of arrows) {
    if (!keep.has(a.s) || !keep.has(a.o)) continue;
    const [x, y] = a.s < a.o ? [a.s, a.o] : [a.o, a.s];
    const k = `${x}\t${y}`;
    let p = pm.get(k);
    if (!p) pm.set(k, (p = { a: x, b: y, papers: new Set(), arrows: [] }));
    for (const q of a.papers) p.papers.add(q);
    p.arrows.push(a);
  }
  const pairs = [...pm.values()];
  for (const p of pairs) {
    p.n = p.papers.size;
    p.arrows.sort((u, v) => v.n - u.n || (u.r < v.r ? -1 : 1));
  }
  const inc = new Map(top.map((id) => [id, []]));
  for (const p of pairs) { inc.get(p.a).push(p); inc.get(p.b).push(p); }
  const chosen = new Set();
  for (const list of inc.values()) {
    list.sort((x, y) => y.n - x.n || y.arrows.length - x.arrows.length);
    for (const p of list.slice(0, K)) chosen.add(p);
  }
  const E = [...chosen];
  // Components of the chosen links.
  const adj0 = new Map();
  for (const p of E) {
    for (const [u, v] of [[p.a, p.b], [p.b, p.a]]) {
      if (!adj0.has(u)) adj0.set(u, []);
      adj0.get(u).push(v);
    }
  }
  const seen = new Set(), comps = [];
  for (const id of top) {
    if (seen.has(id) || !adj0.has(id)) continue;
    const c = [id], st = [id];
    seen.add(id);
    while (st.length) for (const v of adj0.get(st.pop())) if (!seen.has(v)) { seen.add(v); c.push(v); st.push(v); }
    comps.push(c);
  }
  comps.sort((a, b) => b.length - a.length);
  const used = new Set();
  for (const c of comps) if (c.length >= 3 || !used.size) c.forEach((id) => used.add(id));
  const V = top.filter((id) => used.has(id));
  const idx = new Map(V.map((id, i) => [id, i]));
  const links = E.filter((p) => used.has(p.a) && used.has(p.b)).map((p) => ({ i: idx.get(p.a), j: idx.get(p.b), n: p.n, p }));
  const nV = V.length;
  const tSelect = performance.now() - t0;

  // Communities; then fold the tiny ones (< 4) into their best-linked neighbour.
  let comm = louvain(nV, links.map((l) => ({ i: l.i, j: l.j, w: Math.log2(1 + l.n) })), 11);
  for (let pass = 0; pass < 3; pass++) {
    const size = new Map();
    comm.forEach((c) => size.set(c, (size.get(c) || 0) + 1));
    const w = new Map();
    for (const l of links) {
      for (const [a, b] of [[l.i, l.j], [l.j, l.i]]) {
        const ca = comm[a], cb = comm[b];
        if (ca !== cb && size.get(ca) < 4) w.set(`${ca}:${cb}`, (w.get(`${ca}:${cb}`) || 0) + l.n);
      }
    }
    const best = new Map();
    for (const [key, v] of w) {
      const [ca, cb] = key.split(":").map(Number);
      if (!best.has(ca) || best.get(ca)[1] < v) best.set(ca, [cb, v]);
    }
    comm = comm.map((c) => (best.has(c) ? best.get(c)[0] : c));
  }
  const comms = new Map();
  comm.forEach((c, i) => { if (!comms.has(c)) comms.set(c, []); comms.get(c).push(i); });
  const commList = [...comms.values()].sort((a, b) => b.length - a.length || a[0] - b[0]);
  const cOf = new Int32Array(nV);
  commList.forEach((m, ci) => m.forEach((i) => (cOf[i] = ci)));
  const tCom = performance.now() - t0 - tSelect;

  // Force layout, run to convergence before the first draw (no motion).
  const rand = rng(3), x = new Float64Array(nV), y = new Float64Array(nV);
  const maxDeg = nV ? deg(V[0]) : 1;
  const rad = V.map((id) => 2.2 + 10 * Math.sqrt(deg(id) / maxDeg));
  commList.forEach((m, ci) => {
    const a = ci * 2.399963, r = 260 * Math.sqrt((ci + 0.5) / commList.length);
    for (const i of m) { x[i] = r * Math.cos(a) + (rand() - 0.5) * 60; y[i] = r * Math.sin(a) + (rand() - 0.5) * 60; }
  });
  const vx = new Float64Array(nV), vy = new Float64Array(nV), ITER = 700;
  const fx = new Float64Array(nV), fy = new Float64Array(nV);
  const cx = new Float64Array(commList.length), cy = new Float64Array(commList.length);
  for (let it = 0; it < ITER; it++) {
    const alpha = 1 - it / ITER;
    fx.fill(0); fy.fill(0);
    for (let i = 0; i < nV; i++) {
      for (let j = i + 1; j < nV; j++) {
        const dx = x[i] - x[j], dy = y[i] - y[j], d2 = dx * dx + dy * dy + 0.01;
        const minD = rad[i] + rad[j] + 9;
        let f = (cOf[i] === cOf[j] ? 900 : 1100) / d2;
        const d = Math.sqrt(d2);
        if (d < minD) f += ((minD - d) * 0.6) / d;
        fx[i] += dx * f; fy[i] += dy * f; fx[j] -= dx * f; fy[j] -= dy * f;
      }
    }
    for (const l of links) {
      const same = cOf[l.i] === cOf[l.j], rest = same ? 44 : 200, s = same ? 0.05 : 0.003;
      const dx = x[l.j] - x[l.i], dy = y[l.j] - y[l.i], d = Math.sqrt(dx * dx + dy * dy) + 1e-6, f = (s * (d - rest)) / d;
      fx[l.i] += dx * f; fy[l.i] += dy * f; fx[l.j] -= dx * f; fy[l.j] -= dy * f;
    }
    cx.fill(0); cy.fill(0);
    commList.forEach((m, ci) => { for (const i of m) { cx[ci] += x[i] / m.length; cy[ci] += y[i] / m.length; } });
    for (let i = 0; i < nV; i++) {
      fx[i] += (cx[cOf[i]] - x[i]) * 0.012 - x[i] * 0.004;
      fy[i] += (cy[cOf[i]] - y[i]) * 0.012 - y[i] * 0.004;
      vx[i] = (vx[i] + fx[i]) * 0.6; vy[i] = (vy[i] + fy[i]) * 0.6;
      const sp = Math.hypot(vx[i], vy[i]), cap = 2 + 18 * alpha;
      if (sp > cap) { vx[i] *= cap / sp; vy[i] *= cap / sp; }
      x[i] += vx[i]; y[i] += vy[i];
    }
  }
  const tLayout = performance.now() - t0 - tSelect - tCom;

  const cent = commList.map((m) => [m.reduce((a, i) => a + x[i], 0) / m.length, m.reduce((a, i) => a + y[i], 0) / m.length]);
  const rib = new Map();
  for (const l of links) {
    const a = cOf[l.i], b = cOf[l.j];
    if (a === b) continue;
    const k = `${Math.min(a, b)}:${Math.max(a, b)}`;
    rib.set(k, (rib.get(k) || 0) + l.n);
  }
  const ribbons = [...rib]
    .map(([k, w]) => { const [a, b] = k.split(":").map(Number); return { a, b, w }; })
    .filter((r) => commList[r.a].length >= 3 && commList[r.b].length >= 3)
    // Only the strongest bands (about two per neighbourhood), so the map
    // does not turn into a web of bands.
    .sort((a, b) => b.w - a.w)
    .slice(0, Math.max(4, 2 * commList.filter((c) => c.length >= 3).length));
  const labels = V.map((id) => labelOf(id));
  // A neighbourhood is named by its two most connected entities; a name
  // already taken moves on to the next entity.
  const taken = new Set();
  const commName = commList.map((m) => {
    const names = [...new Set([...m].sort((a, b) => deg(V[b]) - deg(V[a])).map((i) => clipChars(labels[i].main, 16)))];
    let name = names.slice(0, 2).join(" · ");
    for (let j = 2; taken.has(name) && j < names.length; j++) name = `${names[0]} · ${names[j]}`;
    taken.add(name);
    return name;
  });
  const nbr = Array.from({ length: nV }, () => new Set());
  links.forEach((l) => { nbr[l.i].add(l.j); nbr[l.j].add(l.i); });
  const t1 = performance.now();
  // The unit of the background clouds: the median link length, but at most
  // 1/20 of the map's diagonal (a sparse map has long links).
  const ll = links.map((l) => Math.hypot(x[l.i] - x[l.j], y[l.i] - y[l.j])).sort((a, b) => a - b);
  let diag = 0;
  if (nV) diag = Math.hypot(Math.max(...x) - Math.min(...x), Math.max(...y) - Math.min(...y));
  const unit = Math.min(ll.length ? ll[ll.length >> 1] : 40, diag / 20 || 40);
  const bg = placeBackground(arrows, V, x, y, fdeg, unit);
  const tBg = performance.now() - t1;
  return {
    V, deg: V.map(deg), labels, links, cOf, commList, commName, x, y, rad, cent, ribbons, nbr, bg,
    nEntities: fdeg.size,
    timings: { select: tSelect, communities: tCom, layout: tLayout, background: tBg, total: performance.now() - t0 },
  };
}

// The faint background: every entity of `arrows` that is not on the map
// (not in `V`). No force layout (73k nodes is too many); a multi-source BFS
// from the map entities instead. Each new entity takes as its parent the
// already placed neighbour with the fewest arrows (the most specific one,
// so the big hubs do not take everything), and sits on a sunflower spiral
// around that parent: the more children a parent has, the wider its cloud
// (radius ~ k^0.4, so a big hub has a dense core and a soft edge, not a
// disc as wide as the map); a deeper hop gets a tighter spiral. Entities that no BFS reaches (other
// components) start new clouds in a wide ring outside the map (a random
// radius, uniform by area), the biggest first: outside the map means "not
// linked to it". `unit`: the spiral scale in layout units (the median link
// length). Returns {n, x, y, parent, nOut} (x, y: Float32Array in layout
// units, like `x`, `y`; parent: Int32Array, the index of the entity each one
// hangs from, < nV for a map entity, else nV + its background index, -1 for
// the first entity of another component; nOut: the entities in other
// components). The line to the parent is a real arrow of the graph.
export function placeBackground(arrows, V, x, y, fdeg, unit = 40) {
  const id2i = new Map();
  V.forEach((id, i) => id2i.set(id, i));
  const nV = V.length;
  for (const id of fdeg.keys()) if (!id2i.has(id)) id2i.set(id, id2i.size);
  const n = id2i.size, nb = n - nV;
  if (!nb) return { n: 0, x: new Float32Array(0), y: new Float32Array(0), parent: new Int32Array(0), nV, nOut: 0 };
  // Adjacency as CSR (undirected; a repeated pair is fine).
  const off = new Int32Array(n + 1), es = new Int32Array(arrows.length), eo = new Int32Array(arrows.length);
  arrows.forEach((a, k) => { const s = id2i.get(a.s), o = id2i.get(a.o); es[k] = s; eo[k] = o; off[s + 1]++; off[o + 1]++; });
  for (let i = 0; i < n; i++) off[i + 1] += off[i];
  const adj = new Int32Array(off[n]), fill = off.slice(0, n);
  for (let k = 0; k < es.length; k++) { adj[fill[es[k]]++] = eo[k]; adj[fill[eo[k]]++] = es[k]; }
  const deg = (i) => off[i + 1] - off[i];

  const X = new Float64Array(n), Y = new Float64Array(n), hop = new Int32Array(n).fill(-1);
  const kids = new Int32Array(n);
  let R = 0;
  for (let i = 0; i < nV; i++) { X[i] = x[i]; Y[i] = y[i]; hop[i] = 0; R = Math.max(R, Math.hypot(x[i], y[i])); }
  const rand = rng(5);
  // Place the entities of one BFS level, given its parents.
  const placeLevel = (level, parent, h) => {
    // Most connected first, so they sit nearest their parent.
    level.sort((a, b) => deg(b) - deg(a) || a - b);
    const step = unit * Math.max(0.08, 0.22 / h);
    for (const u of level) {
      const p = parent[u], k = kids[p]++;
      const ang = k * 2.399963 + rand() * 0.6, r = unit * 0.25 + step * Math.pow(k + 1, 0.4) * (0.85 + 0.3 * rand());
      X[u] = X[p] + r * Math.cos(ang); Y[u] = Y[p] + r * Math.sin(ang);
    }
  };
  const parent = new Int32Array(n).fill(-1);
  const bfs = (front, h0) => {
    let h = h0;
    while (front.length) {
      h++;
      const next = [];
      for (const v of front) {
        for (let e = off[v]; e < off[v + 1]; e++) {
          const u = adj[e];
          if (hop[u] >= 0 && hop[u] < h) continue;
          if (hop[u] < 0) { hop[u] = h; parent[u] = v; next.push(u); }
          else if (deg(v) < deg(parent[u])) parent[u] = v;
        }
      }
      placeLevel(next, parent, h);
      front = next;
    }
  };
  bfs([...Array(nV).keys()], 0);
  // Other components: a ring outside the map, biggest-degree seed first.
  // The ring is wider when it must hold more entities.
  const rest = [];
  for (let i = nV; i < n; i++) if (hop[i] < 0) rest.push(i);
  rest.sort((a, b) => deg(b) - deg(a) || a - b);
  let ring = 0;
  const r0 = 1.15, r1 = r0 + Math.min(0.6, 0.1 + rest.length / 40000);
  for (const s of rest) {
    if (hop[s] >= 0) continue;
    const ang = ring * 2.399963 + rand(), r = R * Math.sqrt(r0 * r0 + (r1 * r1 - r0 * r0) * rand());
    ring++;
    X[s] = r * Math.cos(ang); Y[s] = r * Math.sin(ang); hop[s] = 1;
    bfs([s], 1);
  }
  const bx = new Float32Array(nb), by = new Float32Array(nb);
  for (let i = nV; i < n; i++) { bx[i - nV] = X[i]; by[i - nV] = Y[i]; }
  return { n: nb, x: bx, y: by, parent: parent.slice(nV), nV, nOut: rest.length };
}

const depthClass = (n) => (n >= 3 ? 3 : n === 2 ? 2 : 1);
const depthWidth = (n) => (n >= 3 ? 1.1 + Math.min(2.6, Math.log2(n - 1)) : n === 2 ? 1 : 0.7);

// Draw `m` (buildAtlas) into `el`. opts: {typeClass(id) -> 0..7, typeName(id),
// nodeById, onNode(id), onArrow({s, r, o}), highlight: {a, b} | null}.
// Returns {redraw(), destroy()}.
export function mountAtlas(el, m, opts) {
  const nV = m.V.length;
  el.innerHTML = `<svg class="gx-svg gx-under" aria-hidden="true"></svg><canvas class="gx-bg" aria-hidden="true"></canvas><svg class="gx-svg gx-atlas" role="group" aria-label="Atlas map of the most connected entities. Tab to an entity, Enter to see its arrows."></svg>
    <div class="gx-zoom" role="group" aria-label="Zoom">
      <button type="button" data-z="in" title="Zoom in" aria-label="Zoom in">+</button>
      <button type="button" data-z="out" title="Zoom out" aria-label="Zoom out">−</button>
      <button type="button" data-z="fit" title="Fit the map" aria-label="Fit the map">Fit</button>
    </div>
    ${m.bg && m.bg.n ? `<div class="gx-legend gx-bgkey" aria-hidden="true">
      <span><svg width="10" height="10"><circle cx="5" cy="5" r="2" class="gx-key-dot"/></svg>Other entities</span>
      ${m.bg.nOut ? `<span><svg width="12" height="12"><circle cx="6" cy="6" r="4.5" class="gx-key-ring"/></svg>Outer ring: no path of arrows to the map</span>` : ""}
    </div>` : ""}
    <div class="gx-tip" hidden></div>`;
  const svg = el.querySelector(".gx-atlas"), under = el.querySelector(".gx-under"), tip = el.querySelector(".gx-tip"), bgc = el.querySelector(".gx-bg");
  const legendEl = () => el.parentElement && el.parentElement.querySelector(".gx-legend");
  let W = 0, H = 0, view = null, hover = -1, hoverLink = -1, rebuilding = false;
  const serif = serifFamily();

  function fit() {
    W = el.clientWidth || 800;
    H = el.clientHeight || 600;
    if (!nV) { view = { k: 1, k0: 1, tx: 0, ty: 0 }; return; }
    const pad = 60;
    const x0 = Math.min(...m.x) - pad, x1 = Math.max(...m.x) + pad, y0 = Math.min(...m.y) - pad, y1 = Math.max(...m.y) + pad;
    const k = Math.min(2.2, (W - 40) / (x1 - x0), (H - 70) / (y1 - y0));
    view = { k, k0: k, tx: W / 2 - (k * (x0 + x1)) / 2, ty: 18 + (H - 70) / 2 - (k * (y0 + y1)) / 2 + 6 };
    // The fit frames the map entities; zoom out may go far enough to show
    // the whole background too.
    const b = bgBox();
    const kAll = b ? Math.min((W - 40) / (Math.max(b[2], x1) - Math.min(b[0], x0)), (H - 70) / (Math.max(b[3], y1) - Math.min(b[1], y0))) : k;
    view.kMin = Math.min(k * 0.6, kAll * 0.9);
  }
  let bgBoxCache;
  function bgBox() {
    if (bgBoxCache !== undefined) return bgBoxCache;
    const bg = m.bg;
    if (!bg || !bg.n) return (bgBoxCache = null);
    let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
    for (let i = 0; i < bg.n; i++) {
      const X = bg.x[i], Y = bg.y[i];
      if (X < a) a = X; if (X > c) c = X; if (Y < b) b = Y; if (Y > d) d = Y;
    }
    return (bgBoxCache = [a, b, c, d]);
  }
  const sx = (i) => view.tx + view.k * m.x[i], sy = (i) => view.ty + view.k * m.y[i];
  const hl = opts.highlight;
  const isHl = (l) => hl && ((l.p.a === hl.a && l.p.b === hl.b) || (l.p.a === hl.b && l.p.b === hl.a));

  // Boxes no label may cover: the corner controls. They do not move, so
  // they are measured once per canvas size (a measure forces a layout).
  let obsCache = null, obsKey = "";
  function obstacles() {
    if (obsCache && obsKey === `${W}|${H}`) return obsCache.slice();
    obsKey = `${W}|${H}`;
    const out = [];
    const r0 = el.getBoundingClientRect();
    for (const c of [el.querySelector(".gx-zoom"), legendEl()]) {
      if (!c) continue;
      const r = c.getBoundingClientRect();
      if (r.width) out.push([r.left - r0.left - 4, r.top - r0.top - 4, r.right - r0.left + 4, r.bottom - r0.top + 4]);
    }
    obsCache = out;
    return out.slice();
  }

  // The background entities on a canvas under the SVG: one fill per dot.
  // A full draw of 73k dots takes 40-100 ms, too slow for every frame of a
  // pan or a wheel zoom. So while the view moves, a CSS transform moves the
  // last drawing (with a small margin of MARGIN px on each side; past it the
  // edge of the faint fog is briefly empty). A full draw comes ~150 ms after
  // the view stops, or when the zoom changes by more than 2x. Hover does
  // not draw. (A wide margin made each full draw ~2.5x slower.)
  const MARGIN = 40;
  let bgKey = "", drawn = null, settle = 0;
  function drawBackground(force = false) {
    const bg = m.bg;
    if (!bg || !bg.n) return;
    const css = getComputedStyle(el);
    const col = css.getPropertyValue("--gx-bg-dot").trim() || "#999";
    // Fainter when there are very many dots, so 73k dots stay a soft fog.
    const alpha = (parseFloat(css.getPropertyValue("--gx-bg-alpha")) || 0.3) * Math.min(1, Math.sqrt(20000 / bg.n));
    const dpr = window.devicePixelRatio || 1;
    const key = `${W}|${H}|${dpr}|${col}|${alpha}`;
    const k = view.k, tx = view.tx, ty = view.ty;
    if (key === bgKey && drawn) {
      if (drawn.k === k && drawn.tx === tx && drawn.ty === ty) return;
      const s = k / drawn.k, dx = tx - s * drawn.tx, dy = ty - s * drawn.ty;
      if (s <= 2 && s >= 0.5 && !force) {
        bgc.style.transform = `translate(${dx.toFixed(2)}px,${dy.toFixed(2)}px) scale(${s.toFixed(5)})`;
        clearTimeout(settle);
        settle = setTimeout(() => { if (el.isConnected && view) drawBackground(true); }, 150);
        return;
      }
    }
    bgKey = key;
    drawn = { k, tx, ty };
    clearTimeout(settle);
    const t0 = performance.now();
    const M = MARGIN, CW = W + 2 * M, CH = H + 2 * M;
    bgc.width = Math.round(CW * dpr); bgc.height = Math.round(CH * dpr);
    bgc.style.width = `${CW}px`; bgc.style.height = `${CH}px`;
    bgc.style.left = bgc.style.top = `${-M}px`;
    bgc.style.transformOrigin = `${M}px ${M}px`;
    bgc.style.transform = "";
    const ctx = bgc.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, dpr * M, dpr * M);
    ctx.clearRect(-M, -M, CW, CH);
    // Lines first: each dot to the entity it hangs from (one real arrow).
    const out = (px, py) => px < -M || py < -M || px > W + M || py > H + M;
    if (bg.parent) {
      ctx.strokeStyle = col;
      ctx.globalAlpha = alpha * 0.45;
      ctx.lineWidth = 0.6;
      ctx.beginPath();
      for (let i = 0; i < bg.n; i++) {
        const p = bg.parent[i];
        if (p < 0) continue;
        const px = tx + k * bg.x[i], py = ty + k * bg.y[i];
        const qx = tx + k * (p < bg.nV ? m.x[p] : bg.x[p - bg.nV]), qy = ty + k * (p < bg.nV ? m.y[p] : bg.y[p - bg.nV]);
        if (out(px, py) && out(qx, qy)) continue;
        ctx.moveTo(px, py); ctx.lineTo(qx, qy);
      }
      ctx.stroke();
    }
    ctx.fillStyle = col;
    ctx.globalAlpha = alpha;
    const z = Math.max(1, view.k / view.k0), d = Math.min(4.2, 2.5 * Math.sqrt(z)), h = d / 2;
    for (let i = 0; i < bg.n; i++) {
      const px = tx + k * bg.x[i], py = ty + k * bg.y[i];
      if (out(px, py)) continue;
      ctx.fillRect(px - h, py - h, d, d);
    }
    m.timings.backgroundDraw = performance.now() - t0;
  }

  function render() {
    if (!view) fit();
    const tR = performance.now();
    drawBackground();
    svg.setAttribute("width", W);
    svg.setAttribute("height", H);
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    const z = Math.max(1, view.k / view.k0), sz = Math.sqrt(z);
    const on = hover >= 0;
    let s = "", halos = "";
    // Neighbourhood halos.
    m.commList.forEach((mem, ci) => {
      if (mem.length < 3) return;
      const h = convexHull(mem.map((i) => [sx(i), sy(i)]));
      const pad = 16 + 6 * sz;
      const d = "M" + h.map((p) => p[0].toFixed(1) + "," + p[1].toFixed(1)).join("L") + "Z";
      halos += `<path class="gx-halo gx-h${(ci % 7) + 1}" d="${d}" stroke-width="${(2 * pad).toFixed(1)}" opacity="${on ? 0.45 : 0.9}"/>`;
    });
    // Bands between neighbourhoods: the links between them, summed.
    if (!on) {
      for (const r of m.ribbons) {
        const [a, b] = [m.cent[r.a], m.cent[r.b]];
        const x1 = view.tx + view.k * a[0], y1 = view.ty + view.k * a[1], x2 = view.tx + view.k * b[0], y2 = view.ty + view.k * b[1];
        const mx = (x1 + x2) / 2 - (y2 - y1) * 0.1, my = (y1 + y2) / 2 + (x2 - x1) * 0.1;
        s += `<path class="gx-band" d="M${x1.toFixed(1)},${y1.toFixed(1)}Q${mx.toFixed(1)},${my.toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)}" stroke-width="${(1 + 2.2 * Math.log2(1 + r.w / 6)).toFixed(1)}"/>`;
      }
    }
    // Links, weakest first; a link between neighbourhoods shows only on hover.
    let hits = "";
    const order = m.links.map((l, li) => li).sort((a, b) => m.links[a].n - m.links[b].n);
    for (const li of order) {
      const l = m.links[li];
      const mine = on && (l.i === hover || l.j === hover);
      const inter = m.cOf[l.i] !== m.cOf[l.j];
      const marked = isHl(l) || li === hoverLink;
      if (!mine && !marked && inter) continue;
      const op = marked ? 1 : on ? (mine ? 0.95 : 0.05) : (inter ? 0.45 : 1) * (l.n >= 3 ? Math.min(0.75, 0.22 + 0.09 * Math.log2(l.n)) : l.n === 2 ? 0.6 : 0.95);
      const x1 = sx(l.i), y1 = sy(l.i), x2 = sx(l.j), y2 = sy(l.j);
      const mx = (x1 + x2) / 2 - (y2 - y1) * 0.12, my = (y1 + y2) / 2 + (x2 - x1) * 0.12;
      const d = `M${x1.toFixed(1)},${y1.toFixed(1)}Q${mx.toFixed(1)},${my.toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)}`;
      const cls = marked || mine ? (l.n >= 3 ? "gx-hot3" : "gx-hot") : `gx-d${depthClass(l.n)}`;
      s += `<path class="gx-link ${cls}" d="${d}" stroke-width="${(depthWidth(l.n) * (mine || marked ? 1.5 : 1)).toFixed(2)}" opacity="${op}"/>`;
      if (!on || mine) hits += `<path class="gx-hit" data-l="${li}" d="${d}"/>`;
    }
    // Nodes.
    let nodes = "";
    for (let i = 0; i < nV; i++) {
      const dim = on && i !== hover && !m.nbr[hover].has(i);
      nodes += `<circle class="gx-node gx-t${opts.typeClass(m.V[i])}${dim ? " gx-dim" : ""}${i === hover ? " gx-on" : ""}" data-i="${i}" cx="${sx(i).toFixed(1)}" cy="${sy(i).toFixed(1)}" r="${(m.rad[i] * sz).toFixed(1)}" tabindex="0" role="button" aria-label="${esc(m.labels[i].full)}, ${m.deg[i]} arrows"/>`;
    }
    // Labels: greedy; neighbourhood names first. A label may not touch
    // another label, a corner control, or (if it can) another node's circle.
    const boxes = obstacles();
    const hit = (b) => boxes.some((o) => boxesOverlap(b, o));
    const inView = (b) => b[0] >= 4 && b[2] <= W - 4 && b[1] >= 4 && b[3] <= H - 4;
    // The circles a label should not cover: on hover only the lit ones.
    // They go in a grid of CELL px squares, so a test reads only the near ones.
    const CELL = 40, grid = new Map();
    for (let i = 0; i < nV; i++) {
      if (on && i !== hover && !m.nbr[hover].has(i)) continue;
      const r = m.rad[i] * sz + 1, X = sx(i), Y = sy(i);
      if (X + r < 0 || Y + r < 0 || X - r > W || Y - r > H) continue;
      for (let gx = Math.floor((X - r) / CELL); gx <= Math.floor((X + r) / CELL); gx++) {
        for (let gy = Math.floor((Y - r) / CELL); gy <= Math.floor((Y + r) / CELL); gy++) {
          const key = gx * 4096 + gy;
          if (!grid.has(key)) grid.set(key, []);
          grid.get(key).push([X, Y, r, i]);
        }
      }
    }
    // f = 1: the whole circle; f < 1: only its middle part.
    const onCircle = (b, self, f) => {
      for (let gx = Math.floor(b[0] / CELL); gx <= Math.floor(b[2] / CELL); gx++) {
        for (let gy = Math.floor(b[1] / CELL); gy <= Math.floor(b[3] / CELL); gy++) {
          for (const [X, Y, r, i] of grid.get(gx * 4096 + gy) || []) {
            if (i !== self && boxesOverlap(b, [X - r * f, Y - r * f, X + r * f, Y + r * f])) return true;
          }
        }
      }
      return false;
    };
    let lab = "";
    if (!on) {
      m.commList.forEach((mem, ci) => {
        if (mem.length < 5) return;
        const top = Math.min(...mem.map(sy)) - (16 + 6 * sz) - 6;
        const cxm = mem.reduce((a, i) => a + sx(i), 0) / mem.length;
        const t = m.commName[ci], w = textWidth(t, 14, 400, { italic: true, family: serif });
        const b = [cxm - w / 2, top - 13, cxm + w / 2, top + 4];
        if (!inView(b) || hit(b)) return;
        boxes.push(b);
        lab += `<text class="gx-comm" x="${cxm.toFixed(1)}" y="${top.toFixed(1)}" text-anchor="middle">${esc(t)}</text>`;
      });
    }
    const budget = on ? 0 : Math.round(36 * Math.pow(z, 1.6));
    let want;
    if (on) want = [hover, ...[...m.nbr[hover]].sort((a, b) => m.deg[b] - m.deg[a])];
    else {
      want = [...Array(Math.min(nV, budget)).keys()];
      // Every neighbourhood of 3 or more shows at least its most connected
      // entity (members are in degree order), so a small one is not blank.
      for (const mem of m.commList) if (mem.length >= 3 && mem[0] >= budget) want.push(mem[0]);
    }
    const hub = new Set(on ? [] : m.commList.filter((mem) => mem.length >= 3).map((mem) => mem[0]));
    want.forEach((i, rank) => {
      const big = rank < 12 || i === hover, fs = big ? 12.5 : 11, fw = big ? 600 : 450, L = m.labels[i];
      const t = clipChars(L.main, 28);
      const w = textWidth(t, fs, fw) + (L.sub ? 4 + textWidth(L.sub, 9.5) : 0);
      const r = m.rad[i] * sz, X = sx(i), Y = sy(i);
      const q = r * 0.7;
      const cands = [[X + r + 3, Y + 4, "start"], [X - r - 3, Y + 4, "end"], [X, Y - r - 4, "middle"], [X, Y + r + 12, "middle"],
        [X + q + 2, Y - q - 2, "start"], [X - q - 2, Y - q - 2, "end"], [X + q + 2, Y + q + 10, "start"], [X - q - 2, Y + q + 10, "end"]];
      const boxOf = ([tx, ty, an]) => {
        const x0 = an === "start" ? tx : an === "end" ? tx - w : tx - w / 2;
        return [x0, ty - fs + 2, x0 + w, ty + 3];
      };
      // First a place clear of other circles; then one that covers only
      // their rims (the text halo keeps both readable); then, for a big
      // label, a hub, or a label on hover, any free place.
      const tiers = big || on || hub.has(i) ? [1, 0.5, 0] : [1, 0.5];
      let pick = null;
      for (const f of tiers) {
        for (const c of cands) {
          const b = boxOf(c);
          if (inView(b) && !hit(b) && !(f && onCircle(b, i, f))) { pick = [c, b]; break; }
        }
        if (pick) break;
      }
      if (!pick) return;
      const [[tx, ty, an], b] = pick;
      boxes.push(b);
      lab += `<text class="gx-lab${big ? " gx-big" : ""}" x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" text-anchor="${an}" font-size="${fs}" font-weight="${fw}">${esc(t)}${L.sub ? `<tspan class="gx-sub" font-size="9.5" font-weight="400"> ${esc(L.sub)}</tspan>` : ""}</text>`;
    });
    // The halos go on the SVG under the background canvas, so the faint
    // dots show on the neighbourhood tints too; the rest goes on top.
    under.setAttribute("width", W);
    under.setAttribute("height", H);
    under.setAttribute("viewBox", `0 0 ${W} ${H}`);
    under.innerHTML = halos;
    const fa = document.activeElement, focusI = fa && fa.ownerSVGElement === svg && fa.dataset.i !== undefined ? fa.dataset.i : null;
    rebuilding = true;
    svg.innerHTML = s + `<g class="gx-links">${hits}</g>` + nodes + `<g class="gx-labels" aria-hidden="true">${lab}</g>`;
    if (focusI !== null) { const n = svg.querySelector(`[data-i="${focusI}"]`); if (n) n.focus({ preventScroll: true }); }
    rebuilding = false;
    m.timings.render = performance.now() - tR;
  }

  let raf = 0;
  const req = () => raf || (raf = requestAnimationFrame(() => { raf = 0; if (svg.isConnected) render(); }));
  const zoomAt = (f, px, py) => {
    const nk = Math.min(view.k0 * 8, Math.max(view.kMin || view.k0 * 0.6, view.k * f));
    const r = nk / view.k;
    view.tx = px - r * (px - view.tx);
    view.ty = py - r * (py - view.ty);
    view.k = nk;
    req();
  };
  svg.addEventListener("wheel", (ev) => {
    ev.preventDefault();
    const r = svg.getBoundingClientRect();
    zoomAt(Math.exp(-ev.deltaY * 0.0015), ev.clientX - r.left, ev.clientY - r.top);
  }, { passive: false });
  el.querySelector(".gx-zoom").addEventListener("click", (ev) => {
    const b = ev.target.closest("button");
    if (!b) return;
    if (b.dataset.z === "fit") { fit(); req(); }
    else zoomAt(b.dataset.z === "in" ? 1.4 : 1 / 1.4, W / 2, H / 2);
  });

  const what = (t) => {
    if (!t || !t.dataset) return null;
    if (t.dataset.i !== undefined) return { i: +t.dataset.i };
    if (t.dataset.l !== undefined) return { l: +t.dataset.l };
    return null;
  };
  let down = null;
  svg.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0) return;
    down = { x: ev.clientX, y: ev.clientY, tx: view.tx, ty: view.ty, on: what(ev.target), drag: false, id: ev.pointerId };
  });
  const endDrag = () => { down = null; svg.classList.remove("gx-drag"); };
  svg.addEventListener("pointerup", () => {
    const d = down;
    endDrag();
    if (!d || d.drag || !d.on) return;
    if (d.on.i !== undefined) opts.onNode(m.V[d.on.i]);
    else {
      const p = m.links[d.on.l].p, a = p.arrows[0];
      if (a) opts.onArrow({ s: a.s, r: a.r, o: a.o });
    }
  });
  svg.addEventListener("pointercancel", endDrag);
  svg.addEventListener("pointermove", (ev) => {
    if (down) {
      if (!down.drag && Math.hypot(ev.clientX - down.x, ev.clientY - down.y) > 4) {
        down.drag = true;
        svg.classList.add("gx-drag");
        try { svg.setPointerCapture(down.id); } catch {}
        tip.hidden = true;
      }
      if (down.drag) {
        view.tx = down.tx + ev.clientX - down.x;
        view.ty = down.ty + ev.clientY - down.y;
        req();
        return;
      }
    }
    const w = what(ev.target);
    const i = w && w.i !== undefined ? w.i : -1;
    const li = w && w.l !== undefined ? w.l : -1;
    if (i !== hover || li !== hoverLink) { hover = i; hoverLink = li; req(); }
    if (i < 0 && li < 0) { tip.hidden = true; return; }
    const r = el.getBoundingClientRect();
    showTip(i, li, ev.clientX - r.left, ev.clientY - r.top);
  });
  function showTip(i, li, px, py) {
    if (i >= 0) {
      const id = m.V[i], n = opts.nodeById.get(id) || {}, L = m.labels[i];
      tip.innerHTML = `<b>${esc(L.full)}</b><br><span class="muted">${esc(opts.typeName(id))} · ${m.deg[i].toLocaleString()} arrows here${n.papers ? ` · ${n.papers.toLocaleString()} papers` : ""}</span><br><span class="muted">Click to see its evidence.</span>`;
    } else {
      const p = m.links[li].p, A = opts.labelOf(p.a).main, B = opts.labelOf(p.b).main, a = p.arrows[0];
      const rels = [...new Set(p.arrows.map((x) => x.r.replace(/_/g, " ")))];
      tip.innerHTML = `<b>${esc(A)}</b> — <b>${esc(B)}</b><br><span class="muted">${p.n} paper${p.n === 1 ? "" : "s"} · ${esc(rels.slice(0, 3).join(", "))}${rels.length > 3 ? ` +${rels.length - 3}` : ""}</span><br><span class="muted">Click to open ${esc(opts.labelOf(a.s).main)} ${esc(a.r.replace(/_/g, " "))} ${esc(opts.labelOf(a.o).main)}.</span>`;
    }
    tip.hidden = false;
    const tx = px + 14, ty = py + 12;
    tip.style.left = `${Math.max(4, Math.min(tx, W - tip.offsetWidth - 8))}px`;
    tip.style.top = `${Math.max(4, Math.min(ty, H - tip.offsetHeight - 8))}px`;
  }
  // Keyboard: Tab moves through the entities (most connected first), the
  // focused one lights up like on hover, Enter or Space opens it.
  svg.addEventListener("focusin", (ev) => {
    const w = what(ev.target);
    if (rebuilding || !w || w.i === undefined) return;
    // An entity out of sight comes to the middle of the canvas.
    if (sx(w.i) < 40 || sx(w.i) > W - 40 || sy(w.i) < 40 || sy(w.i) > H - 40) {
      view.tx = W / 2 - view.k * m.x[w.i];
      view.ty = H / 2 - view.k * m.y[w.i];
    }
    if (w.i !== hover) { hover = w.i; hoverLink = -1; }
    req();
    showTip(w.i, -1, sx(w.i), sy(w.i));
  });
  svg.addEventListener("focusout", () => {
    if (rebuilding) return;
    tip.hidden = true;
    if (hover !== -1) { hover = -1; req(); }
  });
  svg.addEventListener("keydown", (ev) => {
    const w = what(ev.target);
    if (!w || w.i === undefined || (ev.key !== "Enter" && ev.key !== " ")) return;
    ev.preventDefault();
    opts.onNode(m.V[w.i]);
  });
  svg.addEventListener("pointerleave", () => {
    tip.hidden = true;
    if (hover !== -1 || hoverLink !== -1) { hover = -1; hoverLink = -1; req(); }
  });

  // A new canvas size refits the map, unless the reader has zoomed or panned.
  let fitted = { k: 0, tx: 0, ty: 0 };
  const ro = typeof ResizeObserver === "function"
    ? new ResizeObserver(() => {
        if (!el.isConnected) { ro.disconnect(); return; }
        if (el.clientWidth === W && el.clientHeight === H) return;
        const untouched = view && view.k === fitted.k && view.tx === fitted.tx && view.ty === fitted.ty;
        if (untouched || !view) { fit(); fitted = { ...view }; }
        else { W = el.clientWidth; H = el.clientHeight; }
        req();
      })
    : null;
  fit();
  fitted = { ...view };
  render();
  if (ro) ro.observe(el);
  // The dot colour comes from the theme: draw again when the theme changes.
  const mo = typeof MutationObserver === "function" ? new MutationObserver(() => req()) : null;
  if (mo) mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return {
    redraw: render,
    destroy() { if (ro) ro.disconnect(); if (mo) mo.disconnect(); cancelAnimationFrame(raf); clearTimeout(settle); },
  };
}
