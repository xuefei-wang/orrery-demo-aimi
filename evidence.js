// Evidence depth: how many distinct papers support one arrow.
//
// An arrow is one subject–relation–object triple of graph.json. A graph.json
// edge row carries `claim_id` (one claim) or `claim_ids` (a merged edge), and
// every claim id starts with its paper key ("loffler2022:findings:000" ->
// "loffler2022"). So the paper count of an arrow is the number of distinct
// paper keys over every row of that triple. Organism suffixes ("@9606") stay
// part of the node id: this is row 1 of the definition table in the Nature
// proposal, not the suffix-merged row. Views must state this definition next
// to any number they show.

export const paperKey = (claimId) => String(claimId || "").split(":", 1)[0];

export const tripleKey = (s, r, o) => `${s}\t${r}\t${o}`;

// Map tripleKey -> Set of paper keys, over the raw graph.json edge rows
// (fields source, relation, target, claim_id | claim_ids).
export function papersByTriple(rows) {
  const out = new Map();
  for (const e of rows) {
    const k = tripleKey(e.source ?? e.subject, e.relation, e.target ?? e.object);
    let set = out.get(k);
    if (!set) out.set(k, (set = new Set()));
    for (const cid of e.claim_ids || [e.claim_id]) if (cid) set.add(paperKey(cid));
  }
  return out;
}

// Histogram of papers per arrow in the bins the views show: 1, 2, 3-5, 6+.
export const DEPTH_BINS = [
  { id: "1", label: "1 paper", min: 1, max: 1 },
  { id: "2", label: "2 papers", min: 2, max: 2 },
  { id: "3-5", label: "3–5 papers", min: 3, max: 5 },
  { id: "6+", label: "6+ papers", min: 6, max: Infinity },
];

export function depthHistogram(byTriple) {
  const counts = DEPTH_BINS.map(() => 0);
  let total = 0;
  for (const set of byTriple.values()) {
    const n = set.size;
    if (!n) continue;
    total++;
    const i = DEPTH_BINS.findIndex((b) => n >= b.min && n <= b.max);
    counts[i]++;
  }
  return { total, bins: DEPTH_BINS.map((b, i) => ({ ...b, count: counts[i] })) };
}

// Depth class 1..3 for styling: 1 = one paper, 2 = two, 3 = three or more.
export const depthClass = (nPapers) => (nPapers >= 3 ? 3 : nPapers === 2 ? 2 : 1);

export const DEPTH_DEFINITION =
  "Papers per arrow = distinct paper keys per subject–relation–object triple; organism suffixes kept.";
