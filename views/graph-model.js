// Pure helpers for the graph view — no DOM, no fetch — so they can be unit
// tested with node:test (tools/tests/graph-model.test.mjs).

// Candidate "min degree" cuts for the overview, in the order the picker tries them.
// The steps past 13 are for the large biology graphs: signaling (7,050 nodes)
// still kept 1,062 nodes at degree >= 13, and immunology 660.
export const DEGREE_STEPS = [1, 2, 3, 4, 5, 8, 13, 21, 34, 55, 89, 144];

// Default size budget for the overview: the smallest degree cut that leaves at
// most this many nodes on the canvas is the one a fresh visit gets.
export const OVERVIEW_TARGET = 200;

// Edge budget of one drawn view (a toolbar control; 0 = every edge). The hubs
// of a large graph link to each other densely: signaling's 94 nodes of degree
// >= 89 still share 1,472 merged edges, and its old degree >= 13 overview drew
// 11,668 SVG paths, a wall of lines that took seconds to build and to repaint
// on hover. Past the budget the view keeps the best-supported edges (capEdges).
export const EDGE_BUDGET_STEPS = [300, 600, 1200, 2400, 0];
export const DEFAULT_EDGE_BUDGET = 600;

// At most `budget` of the merged edges (mergeEdges output, with `weight`):
// the edges that touch `keep` (a focused node) first, then the edges with more
// claims, ties in input order. The kept edges come back in input order, so the
// drawing does not reorder when the budget changes. budget <= 0 keeps all.
// `dropped` is the number of edges left out.
export function capEdges(edges, budget, keep = "") {
  if (!(budget > 0) || edges.length <= budget) return { edges, dropped: 0 };
  const own = (e) => (keep && (e.subject === keep || e.object === keep) ? 0 : 1);
  const ranked = edges.map((e, i) => ({ e, i, own: own(e), w: e.weight || 1 }));
  ranked.sort((a, b) => a.own - b.own || b.w - a.w || a.i - b.i);
  const kept = ranked.slice(0, budget).sort((a, b) => a.i - b.i).map((x) => x.e);
  return { edges: kept, dropped: edges.length - kept.length };
}

// The next larger edge budget after `budget` (0 = every edge is the largest).
export function nextEdgeBudget(budget) {
  const sized = EDGE_BUDGET_STEPS.filter((b) => b > 0);
  const next = sized.find((b) => b > budget);
  return next === undefined ? 0 : next;
}

// Fold raw edges (one per claim) into one edge per (subject, relation, object)
// triple. The merged edge carries every claim id behind it and a weight; the
// first claim stays in `claim_id` so existing single-claim consumers keep
// working. Order of first appearance is preserved.
export function mergeEdges(edges) {
  const byKey = new Map();
  for (const e of edges) {
    const key = `${e.subject} ${e.relation} ${e.object}`;
    // An edge that already carries `claim_ids` keeps its list; any other edge
    // brings its one `claim_id`.
    const ids = Array.isArray(e.claim_ids) ? e.claim_ids : [e.claim_id];
    const hit = byKey.get(key);
    if (hit) {
      hit.claim_ids.push(...ids);
      hit.weight += ids.length;
    } else {
      byKey.set(key, { ...e, claim_id: e.claim_id ?? ids[0], claim_ids: [...ids], weight: ids.length });
    }
  }
  return [...byKey.values()];
}

// The relation as the view names one edge. A comparison relation says little
// without WHAT it compares, so when the claims behind the edge carry a
// `metric` qualifier it follows the name: "outperforms (CMC)". Any relation
// gets this, by data alone. Every distinct metric of the folded claims is
// listed in order of first appearance ("; " because a metric can hold a
// comma); blank ones are skipped, and an edge with none keeps the bare name.
export function relationLabel(relation, metrics) {
  const named = [...new Set((metrics || []).map((m) => String(m ?? "").trim()).filter(Boolean))];
  return named.length ? `${relation} (${named.join("; ")})` : relation;
}

// How each relation's edges are drawn: one of REL_HUES validated hues
// (style.css --rel-1 … --rel-8, stepped per theme) times a dash style, so up
// to 24 relations stay distinct without a generated ninth hue (domains carry
// up to 15). The most used relations take the solid lines, ties by name, so
// the assignment follows the data and not the edge order. Past 24 it repeats.
export const REL_HUES = 8;
export const REL_DASHES = ["solid", "dashed", "dotted"];
export function relationStyles(edges) {
  const count = new Map();
  for (const e of edges) count.set(e.relation, (count.get(e.relation) || 0) + 1);
  const order = [...count.keys()].sort((a, b) => count.get(b) - count.get(a) || a.localeCompare(b));
  return new Map(
    order.map((r, i) => [r, { hue: (i % REL_HUES) + 1, dash: REL_DASHES[Math.floor(i / REL_HUES) % REL_DASHES.length] }]),
  );
}

// Number of nodes that keep at least one edge once every node with degree < k
// is removed. `degree` is the node's full-graph degree as emitted by the build.
export function nodesAtDegree(nodes, edges, k) {
  const deg = new Map(nodes.map((n) => [n.id, n.degree || 0]));
  const present = new Set();
  for (const e of edges) {
    if ((deg.get(e.source) || 0) >= k && (deg.get(e.target) || 0) >= k) {
      present.add(e.source);
      present.add(e.target);
    }
  }
  return present.size;
}

// Smallest degree step whose pruned view has at most `target` nodes; the
// largest step if none does. Small graphs therefore get 1 (nothing hidden).
export function pickMinDegree(nodes, edges, target = OVERVIEW_TARGET) {
  for (const k of DEGREE_STEPS) {
    if (nodesAtDegree(nodes, edges, k) <= target) return k;
  }
  return DEGREE_STEPS[DEGREE_STEPS.length - 1];
}

// Column order for the graph's entity-type layout. `declared` (a domain's
// meta.graph.column_order, or undefined) wins for the types it names, in
// its own order, skipping any it names that aren't actually present; every
// other present type follows in the existing degree-then-name order. With
// no declaration this reproduces today's order exactly.
export function orderTypes(types, typeDegree, declared) {
  const present = new Set(types);
  const byDegreeThenName = [...types].sort(
    (a, b) => (typeDegree[b] || 0) - (typeDegree[a] || 0) || a.localeCompare(b),
  );
  if (!Array.isArray(declared)) return byDegreeThenName;
  const first = declared.filter((t) => present.has(t));
  const firstSet = new Set(first);
  return [...first, ...byDegreeThenName.filter((t) => !firstSet.has(t))];
}

// Tokens a shared-vocabulary test can compare: lowercase alphanumeric runs.
// "MoSe2/WS2 heterobilayers" -> ["mose2", "ws2", "heterobilayers"].
function tokens(text) {
  return String(text || "").toLowerCase().match(/[a-z0-9]+/g) || [];
}

// Does a quantity label talk about the same thing as one of the two nodes?
// A token of 4+ characters may match loosely (substring, so "exciton" reaches
// "excitons"); a 2-3 character token — "Tc", "gap" — must match a whole token
// exactly, because a short fragment matches almost anything. One-character
// tokens never count.
function sharesVocabulary(quantity, nodeTokens) {
  const qs = tokens(quantity);
  for (const q of qs) {
    if (q.length < 2) continue;
    for (const n of nodeTokens) {
      if (q === n) return true;
      if (q.length >= 4 && n.length >= 4 && (n.includes(q) || q.includes(n))) return true;
    }
  }
  return false;
}

// The one number on a claim that is EVIDENCE FOR this relation, or null.
// A claim commonly carries several unrelated numbers, so taking numbers[0]
// labels the relation with whatever the paper happened to state first — a
// "hosts → hybridised exciton states" edge suffixed with a PL redshift. Only a
// number whose quantity label shares vocabulary with the subject or the object
// is allowed to speak for the edge; when none does, the edge shows no value.
export function pickEvidenceNumber(numbers, subjectId, objectId) {
  const nodeTokens = [...tokens(subjectId), ...tokens(objectId)].filter((t) => t.length >= 2);
  for (const number of numbers || []) {
    if (!number || (number.value === null || number.value === undefined || number.value === "")) continue;
    if (sharesVocabulary(number.quantity, nodeTokens)) return number;
  }
  return null;
}

// --- gene modules (modules.json, tools/build_modules.py) ---
// A module node's id. The prefix keeps it apart from every graph node id.
export const MODULE_PREFIX = "module:";
export const MODULE_TYPE = "gene_module";
export const moduleNodeId = (id) => `${MODULE_PREFIX}${id}`;
export const isModuleNode = (id) => typeof id === "string" && id.startsWith(MODULE_PREFIX);

// The key that joins one graph edge (per claim) to the module edge it folds into.
const pairKey = (cid, s, r, o) => `${cid}\t${s}\t${r}\t${o}`;

// The graph with the "Gene modules" toggle on. `edges` are the per-claim
// graph edges ({subject, object, relation, layer, claim_id}); `bundle` is
// modules.json ({modules, edges}). A module edge's `pairs` are
// [claim_id, gene node or null, object term or null]. Every graph edge that a
// module edge counts (via "gene": source -relation-> gene, that claim) is
// taken out, and one per-claim edge source -> module node is put in its
// place, so mergeEdges folds them as it folds any edge. A gene in three
// modules gives three module edges. The rows from unresolved objects (via
// "program_term" and "mrna_term") have no graph edge to take out; they only
// add. Returns {edges, nodes (the module nodes that have an edge), detail,
// hidden}: detail maps pairKey(claim, source, relation, module node) to
// {genes, terms, via} for the panel; hidden counts the graph edges taken out.
// `only` (a module id) folds into that one module and leaves every other
// expression edge as it is.
// The default fold: the immune Hallmark sets and the four macrophage sets.
// The other Hallmark sets (allograft rejection, apoptosis, hypoxia, ...) hold
// many inflammatory genes too, so with all 50 on every cytokine edge fans out
// to a dozen modules; they stay one pick away ("All modules").
export const IMMUNE_MODULES = [
  "HALLMARK_INTERFERON_ALPHA_RESPONSE",
  "HALLMARK_INTERFERON_GAMMA_RESPONSE",
  "HALLMARK_TNFA_SIGNALING_VIA_NFKB",
  "HALLMARK_INFLAMMATORY_RESPONSE",
  "HALLMARK_IL6_JAK_STAT3_SIGNALING",
  "HALLMARK_IL2_STAT5_SIGNALING",
  "HALLMARK_COMPLEMENT",
  "COATES_MACROPHAGE_M1_VS_M2_UP",
  "COATES_MACROPHAGE_M1_VS_M2_DN",
  "FOSTER_TOLERANT_MACROPHAGE_UP",
  "FOSTER_TOLERANT_MACROPHAGE_DN",
];
export const IMMUNE_PICK = "immune";

// `only`: "" every module; IMMUNE_PICK the IMMUNE_MODULES group; else one module id.
export function applyModules(edges, bundle, only = "") {
  const keep = only === IMMUNE_PICK ? new Set(IMMUNE_MODULES) : only ? new Set([only]) : null;
  const replaced = new Set();
  const added = [];
  const detail = new Map();
  const modById = new Map((bundle?.modules || []).map((m) => [m.id, m]));
  const used = new Map();
  const addOnce = (list, v) => { if (v && !list.includes(v)) list.push(v); };
  for (const me of bundle?.edges || []) {
    if (keep && !keep.has(me.module)) continue;
    const target = moduleNodeId(me.module);
    for (const [cid, gene, term] of me.pairs || []) {
      if (me.via === "gene" && gene) replaced.add(pairKey(cid, me.source, me.relation, gene));
      const key = pairKey(cid, me.source, me.relation, target);
      let d = detail.get(key);
      if (!d) {
        // One drawn edge per (claim, source, relation, module).
        d = { genes: [], terms: [], via: [] };
        detail.set(key, d);
        added.push({ subject: me.source, object: target, relation: me.relation, layer: me.layer || "", claim_id: cid });
        used.set(target, (used.get(target) || 0) + 1);
      }
      addOnce(d.genes, gene);
      addOnce(d.terms, term);
      addOnce(d.via, me.via);
    }
  }
  const kept = edges.filter((e) => !replaced.has(pairKey(e.claim_id, e.subject, e.relation, e.object)));
  const nodes = [...used.keys()].map((id) => {
    const m = modById.get(id.slice(MODULE_PREFIX.length)) || {};
    return { id, type: MODULE_TYPE, degree: used.get(id), papers: 0, label: m.name || id, module: m };
  });
  return { edges: [...kept, ...added], nodes, detail, hidden: edges.length - kept.length };
}

// What the panel shows for one merged source -> module edge: every gene and
// object term behind its claims, in first-seen order, with the claims that
// name each gene. `detail` is applyModules().detail.
export function moduleEdgeDetail(edge, detail) {
  const genes = new Map();
  const terms = [];
  for (const cid of edge.claim_ids || [edge.claim_id]) {
    const d = detail.get(pairKey(cid, edge.subject, edge.relation, edge.object));
    if (!d) continue;
    for (const g of d.genes) genes.set(g, [...(genes.get(g) || []), cid]);
    for (const t of d.terms) if (!terms.includes(t)) terms.push(t);
  }
  return { genes: [...genes.entries()].map(([gene, claims]) => ({ gene, claims })), terms };
}

// The claim-level detail of one claim behind a module edge, or null.
export function moduleClaimDetail(edge, cid, detail) {
  return detail.get(pairKey(cid, edge.subject, edge.relation, edge.object)) || null;
}

// --- the atlas map and the evidence fan (graph.js, atlas.js, fan.js) ---

// The evidence filter of the Graph tab (URL param `papers`): "2" or "3"
// keeps the arrows with at least that many papers, "1only" keeps only the
// single-paper arrows, and anything else (or nothing) keeps every arrow.
export function parsePapersParam(v) {
  if (v === "1only") return { key: "1only", min: 1, only1: true };
  if (v === "2" || v === "3") return { key: v, min: +v, only1: false };
  return { key: "", min: 1, only1: false };
}

// Does an arrow with `n` papers pass the filter of parsePapersParam?
export const papersPass = (n, f) => (f && f.only1 ? n === 1 : n >= ((f && f.min) || 1));

// The "<s>|<r>|<o>" value of the URL param `arrow`. A node id may hold a
// "|", so the split takes the relation from `relations` (a Set) and both
// ends from `hasNode`; with no such split it falls back to the plain
// three-part split. Returns {s, r, o} or null.
export function parseArrowParam(v, relations, hasNode) {
  if (!v) return null;
  const parts = String(v).split("|");
  if (parts.length < 3) return null;
  for (let i = 1; i < parts.length - 1; i++) {
    const s = parts.slice(0, i).join("|"), r = parts[i], o = parts.slice(i + 1).join("|");
    if ((!relations || relations.has(r)) && (!hasNode || (hasNode(s) && hasNode(o)))) return { s, r, o };
  }
  return parts.length === 3 ? { s: parts[0], r: parts[1], o: parts[2] } : null;
}

// Display name of a graph node, for drawing only (the id stays the key):
// {main, sub, full}. An organism in brackets becomes a short muted tag
// ("(Homo sapiens)" -> "human"); the ortholog group gets no tag. An
// all-caps process name reads as a phrase ("CELL_DEATH" -> "Cell death").
const ORGANISM = {
  "Homo sapiens": "human", "Mus musculus": "mouse", "Rattus norvegicus": "rat",
  "ortholog group, organism not stated": "", "Danio rerio": "zebrafish",
  "Drosophila melanogaster": "fly", "Saccharomyces cerevisiae": "yeast",
  "Caenorhabditis elegans": "worm", "Xenopus laevis": "frog", "Gallus gallus": "chicken",
};
const TAXON = { 9606: "human", 10090: "mouse", 10116: "rat", 7955: "zebrafish", 7227: "fly", 4932: "yeast", 559292: "yeast", 6239: "worm", 8355: "frog", 9031: "chicken", orth: "" };
export function entityLabel(n) {
  const id = String((n && n.id) ?? "");
  let s = (n && n.label) || id, sub = "";
  const m = s.match(/^(.*?)\s*\(([^()]*)\)$/);
  const tax = id.match(/@(\w+)$/);
  if (m && (m[2] in ORGANISM || tax)) {
    s = m[1];
    sub = m[2] in ORGANISM ? ORGANISM[m[2]] : m[2];
  } else if (tax && s === id) {
    s = id.slice(0, -tax[0].length);
    sub = tax[1] in TAXON ? TAXON[tax[1]] : tax[1];
  }
  if (/^[A-Z][A-Z_]{3,}$/.test(s) && /process|compartment|phenotype|cell_state/.test((n && n.type) || ""))
    s = s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, " ");
  else if (/^[A-Z0-9-]+(_[A-Z0-9-]+)+$/.test(s)) s = s.replace(/_/g, " ");
  return { main: s, sub, full: (n && n.label) || id };
}

// One side of the evidence fan. `list`: the arrows into (other = "s") or out
// of (other = "o") the focus, each {s, r, o, n} with n = papers. The `max`
// best-supported arrows are shown (ties: the other end's degree, via
// `degreeOf`), grouped by relation, the groups by their summed papers.
// Returns {groups: [{rel, rows, total}], n, rest, restSingle}: rest is the
// number of arrows left out, restSingle how many of those have one paper.
export function fanSide(list, other, max = 20, degreeOf = () => 0) {
  const rows = [...list].sort(
    (a, b) => b.n - a.n || degreeOf(b[other]) - degreeOf(a[other]) || String(a[other]).localeCompare(String(b[other])),
  );
  const shown = rows.slice(0, max), rest = rows.slice(max);
  const relTotal = new Map();
  for (const r of rows) relTotal.set(r.r, (relTotal.get(r.r) || 0) + 1);
  const groups = new Map();
  for (const r of shown) (groups.get(r.r) || groups.set(r.r, []).get(r.r)).push(r);
  const out = [...groups]
    .map(([rel, rs]) => ({ rel, rows: rs, total: relTotal.get(rel), w: rs.reduce((a, r) => a + r.n, 0) }))
    .sort((a, b) => b.w - a.w || a.rel.localeCompare(b.rel));
  return { groups: out, n: rows.length, rest: rest.length, restSingle: rest.filter((r) => r.n === 1).length };
}

// A deterministic PRNG (LCG), so a layout is the same on every visit.
export function rng(seed = 7) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

// Louvain communities of a weighted undirected graph: `n` nodes, `links`
// [{i, j, w}]. Up to four levels, node order shuffled by `seed`. Returns
// the community index of each node (0..k-1, in order of first node).
export function louvain(n, links, seed = 11) {
  const rand = rng(seed);
  let member = Array.from({ length: n }, (_, i) => i), cur = n;
  let es = links.map((e) => [e.i, e.j, e.w]);
  for (let lvl = 0; lvl < 4; lvl++) {
    const adj = Array.from({ length: cur }, () => new Map());
    for (const [a, b, w] of es) {
      adj[a].set(b, (adj[a].get(b) || 0) + w);
      adj[b].set(a, (adj[b].get(a) || 0) + w);
    }
    const k = new Float64Array(cur);
    let m2 = 0;
    for (let i = 0; i < cur; i++) for (const [, w] of adj[i]) { k[i] += w; m2 += w; }
    if (!m2) break;
    const comm = Int32Array.from({ length: cur }, (_, i) => i), tot = Float64Array.from(k);
    const order = Array.from({ length: cur }, (_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    let moved = true, any = false, guard = 0;
    while (moved && guard++ < 30) {
      moved = false;
      for (const i of order) {
        const ci = comm[i], wc = new Map();
        for (const [j, w] of adj[i]) if (j !== i) wc.set(comm[j], (wc.get(comm[j]) || 0) + w);
        tot[ci] -= k[i];
        let best = ci, gain = (wc.get(ci) || 0) - (tot[ci] * k[i]) / m2;
        for (const [c, w] of wc) {
          const g = w - (tot[c] * k[i]) / m2;
          if (g > gain + 1e-12) { gain = g; best = c; }
        }
        tot[best] += k[i];
        comm[i] = best;
        if (best !== ci) moved = any = true;
      }
    }
    if (!any) break;
    const ren = new Map();
    comm.forEach((c) => ren.has(c) || ren.set(c, ren.size));
    member = member.map((c) => ren.get(comm[c]));
    es = es.map(([a, b, w]) => [ren.get(comm[a]), ren.get(comm[b]), w]);
    cur = ren.size;
  }
  const ren = new Map();
  return member.map((c) => (ren.has(c) ? ren.get(c) : ren.set(c, ren.size).get(c)));
}

// Convex hull of [x, y] points (monotone chain).
export function convexHull(points) {
  const pts = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const p of pts) {
    while (lo.length > 1 && cr(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop();
    lo.push(p);
  }
  for (const p of pts.reverse()) {
    while (up.length > 1 && cr(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop();
    up.push(p);
  }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}

// Do two boxes [x0, y0, x1, y1] overlap?
export const boxesOverlap = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
