// Translation tab: the mouse -> human translation table (translation.json,
// from tools/build_translation.py). One row per finding in mouse macrophages
// or monocytes: its status, and the human claims of this corpus that confirm
// it, contradict it, or differ by condition (unrelated pairs are not listed).
//
// Layout: one card per mouse finding, with the mouse finding on the left and
// its human evidence on the right (stacked on a narrow screen). Two kinds of
// link, always labelled the same way: "Paper ↗" opens the paper (DOI) in a new
// tab; "Claim →" opens the claim on the Claims tab (all its quotes and its
// experiment). Quotes are folded; the judge's reason stays visible.
//
// Filters: status (the select, or a click on a status card), pathway (the
// most common graph layer of the mouse claim's edges), text (claim text, paper
// title, cite key), and "another paper's evidence only". The filters are kept
// in the hash query (#/translation?status=…&pathway=…&q=…&independent=1), so
// a filtered view can be shared. Rows with human evidence come first.
import { load, fmt } from "../data.js";

const esc = (s) =>
  String(s ?? "").replace(/[&<>"]/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
  );

// Also the sort order of the rows: evidence first.
const STATUSES = [
  "confirmed",
  "contradicted",
  "mixed",
  "differs by condition",
  "no human evidence in the corpus",
  "not translatable (no ortholog mapping)",
  "failed",
  "unjudged",
];
const RANK = Object.fromEntries(STATUSES.map((s, i) => [s, i]));
// Colour classes of the Claims tab's verdict chips.
const STATUS_CLASS = {
  confirmed: "v-supported",
  contradicted: "v-wrong",
  mixed: "v-uncertain",
  "differs by condition": "v-uncertain",
};
const VERDICT = {
  confirms: ["confirms", "v-supported"],
  contradicts: ["contradicts", "v-wrong"],
  differs_by_condition: ["differs by condition", "v-uncertain"],
  failed: ["judge failed", ""],
  unjudged: ["not judged", ""],
};
// Pair order inside a card: the strongest evidence first.
const VERDICT_RANK = { contradicts: 0, confirms: 1, differs_by_condition: 2, failed: 3, unjudged: 4 };
// A pair that says something about the finding (a failed or unjudged pair
// does not), so a row is "same paper only" when all of these are its own.
const EVIDENCE = new Set(["confirms", "contradicts", "differs_by_condition"]);
const PAGE = 50;

// papers.json, keyed by cite key; set in render(). A claim id is
// "<cite key>:<section>:<n>", so the paper is the part before the first ":".
let papers = {};
const keyOf = (cid) => String(cid).split(":")[0];
const paperOf = (cid) => papers[keyOf(cid)];

// The readout flags (tools/build_readouts.py), when the bundle carries them:
// the readout comes from a construct (a tag or an ectopic protein), and DNA,
// RNA or a virus went into the measured cells. Both can change macrophage
// signaling, so a confirmation that rests on them is weaker.
const roTip = (o) =>
  `Readout: ${esc(o.readout || "?")}; delivery: ${esc(o.delivery || "?")}.`;
const readoutChip = (o) =>
  !o
    ? ""
    : (o.perturbs_measurement
        ? `<span class="chip tr-ro" title="${roTip(o)} The readout comes from a construct, which can act unlike the native protein.">readout may perturb</span>`
        : "") +
      (o.nucleic_acid_delivery
        ? `<span class="chip tr-ro soft" title="${roTip(o)} DNA, RNA or a virus went into the cells; in macrophages this alone can start innate sensing.">transfected / transduced</span>`
        : "");

// The paper line and the two links of one claim.
function source(cid) {
  const p = paperOf(cid);
  const href = p && (p.doi ? `https://doi.org/${p.doi}` : p.url);
  const where = p ? [p.journal, p.year].filter(Boolean).join(", ") : "";
  return `<div class="tr-src">
      ${p ? `<span class="tr-title">${esc(p.title)}</span>` : ""}
      <span class="tr-meta">${where ? `${esc(where)} · ` : ""}<span class="mono">${esc(keyOf(cid))}</span></span>
      <span class="tr-links">
        ${href ? `<a class="tr-link" href="${esc(href)}" target="_blank" rel="noopener" title="Open the paper (new tab)">Paper ↗</a>` : ""}
        <a class="tr-link" href="#/claims?claim=${encodeURIComponent(cid)}" title="Open this claim on the Claims tab: all quotes and the experiment">Claim →</a>
      </span>
    </div>`;
}

const quote = (q) =>
  q
    ? `<details class="tr-quote"><summary>Quote</summary><blockquote><span class="qt">${esc(q)}</span></blockquote></details>`
    : "";

function pairHTML(p) {
  const [label, cls] = VERDICT[p.verdict] || [p.verdict, ""];
  return `<div class="tr-pair">
    <div class="head"><span class="chip ${cls}">${esc(label)}</span>
      ${p.same_paper ? `<span class="chip tr-sp" title="The same paper as the mouse finding: not independent evidence">same paper</span>` : ""}
      ${readoutChip(p)}
      <span class="tr-sys">${esc(p.system)}</span></div>
    <div class="tr-text">${esc(p.text)}</div>
    ${p.reason ? `<div class="tr-reason"><span class="k">Judge</span>${esc(p.reason)}</div>` : ""}
    ${source(p.human_claim)}
    ${quote(p.quote)}
  </div>`;
}

function rowHTML(r) {
  const pairs = [...(r.pairs || [])].sort(
    (a, b) => (VERDICT_RANK[a.verdict] ?? 9) - (VERDICT_RANK[b.verdict] ?? 9),
  );
  const sameOnly = !r.independent && pairs.some((p) => EVIDENCE.has(p.verdict));
  return `<article class="tr-row">
    <div class="tr-rowhead"><span class="chip ${STATUS_CLASS[r.status] || ""}">${esc(r.status)}</span>
      ${sameOnly ? `<span class="chip tr-sp" title="Every human claim here comes from the mouse finding's own paper">same paper only</span>` : ""}
      ${r.pathway ? `<span class="chip">${esc(r.pathway)}</span>` : ""}
    </div>
    <div class="tr-cols">
      <section class="tr-side tr-mouse">
        <div class="tr-label">Mouse finding</div>
        <div class="tr-sys">${esc(r.system)} ${readoutChip(r)}</div>
        <div class="tr-text">${esc(r.text)}</div>
        ${source(r.mouse_claim)}
        ${quote(r.quote)}
      </section>
      <section class="tr-side tr-human">
        <div class="tr-label">Human evidence${pairs.length ? ` (${pairs.length})` : ""}</div>
        ${
          pairs.length
            ? pairs.map(pairHTML).join("")
            : `<div class="tr-none">No human claim in this corpus tests this finding.</div>`
        }
      </section>
    </div>
  </article>`;
}

export async function render(root, params) {
  let d;
  try {
    d = await load("translation");
    papers = await load("papers").catch(() => ({}));
  } catch {
    root.innerHTML = `<h1>Translation</h1>
      <p class="lead">This domain has no translation table yet
      (<span class="mono">tools/build_translation.py</span>).</p>`;
    return;
  }
  const rows = [...(d.rows || [])].sort(
    (a, b) =>
      (RANK[a.status] ?? 99) - (RANK[b.status] ?? 99) ||
      (b.pairs || []).length - (a.pairs || []).length,
  );
  const counts = {};
  for (const r of rows) counts[r.status] = (counts[r.status] || 0) + 1;
  const pathways = [...new Set(rows.map((r) => r.pathway).filter(Boolean))].sort();
  const opt = (v, label, sel) =>
    `<option value="${esc(v)}"${v === sel ? " selected" : ""}>${esc(label)}</option>`;
  const rep = d.report || {};
  root.innerHTML = `
    <h1>Translation</h1>
    <p class="lead">Each card is one finding in mouse macrophages or monocytes (left)
      and the human claims in this corpus that test the same relationship (right).
      Click a status to show only those findings.</p>
    <details class="how tr-help"><summary>How to read this table</summary>
      <dl>
        <dt>Confirmed / contradicted</dt><dd>A human claim states the same result, or the opposite result,
          for the same perturbation, stimulus and readout.</dd>
        <dt>Mixed</dt><dd>Some human claims confirm and some contradict.</dd>
        <dt>Differs by condition</dt><dd>The human claims test the same relationship, but with another
          stimulus, dose, timing, cell type or readout.</dd>
        <dt>No human evidence in the corpus</dt><dd>The papers here have no human test of the finding.
          This does not mean that nobody did the test.</dd>
        <dt><span class="chip tr-sp">same paper</span></dt><dd>The human claim comes from the paper of the
          mouse finding. A paper that tests both species states two results, and one does not
          corroborate the other. A card with no other paper's claim is marked
          <span class="chip tr-sp">same paper only</span>.</dd>
        <dt>Links</dt><dd><b>Paper ↗</b> opens the paper in a new tab. <b>Claim →</b> opens the claim on the
          Claims tab, with all its quotes and its experiment.</dd>
        <dt>Judge</dt><dd>The model's reason for the verdict, from the quotes of both claims.</dd>
      </dl>
      <p class="dim">${fmt(rows.length)} mouse findings; ${fmt(rep.judged_pairs || 0)} judged
        mouse–human pairs of ${fmt(rep.candidate_pairs || 0)} candidates;
        ${fmt(rows.filter((r) => r.independent).length)} findings cite a human claim from another paper.</p>
    </details>
    <div class="grid stat-row tr-stats">${STATUSES.filter((s) => counts[s])
      .map(
        (s) => `<button type="button" class="card stat stat-filter tr-stat" data-status="${esc(s)}" aria-pressed="false">
          <div class="n">${fmt(counts[s])}</div><div class="k">${esc(s)}</div></button>`,
      )
      .join("")}</div>
    <div class="toolbar tr-toolbar">
      <input type="search" id="tr-q" placeholder="Search claim text, paper title or cite key" value="${esc(params.q || "")}">
      <select id="tr-status">${opt("", "every status", params.status || "")}${STATUSES.filter(
        (s) => counts[s],
      )
        .map((s) => opt(s, `${s} (${fmt(counts[s])})`, params.status))
        .join("")}</select>
      <select id="tr-path">${opt("", "every pathway", params.pathway || "")}${pathways
        .map((p) => opt(p, p, params.pathway))
        .join("")}</select>
      <label class="tr-indep"><input type="checkbox" id="tr-indep"${
        params.independent ? " checked" : ""
      }> another paper's evidence only</label>
      <span class="count" id="tr-n"></span>
    </div>
    <div id="tr-rows"></div>
    <div class="toolbar tr-more"><button id="tr-more">Show more</button></div>`;

  const q = root.querySelector("#tr-q");
  const st = root.querySelector("#tr-status");
  const pw = root.querySelector("#tr-path");
  const ind = root.querySelector("#tr-indep");
  const list = root.querySelector("#tr-rows");
  const more = root.querySelector("#tr-more");
  const n = root.querySelector("#tr-n");
  const cards = [...root.querySelectorAll(".tr-stat")];
  let shown = 0;
  let hits = [];

  const titleOf = (cid) => ((paperOf(cid) || {}).title || "").toLowerCase();
  const matches = (cid, text, needle) =>
    text.toLowerCase().includes(needle) ||
    titleOf(cid).includes(needle) ||
    keyOf(cid).toLowerCase().includes(needle);

  // Keep the filters in the hash without a new history entry (replaceState
  // does not fire hashchange, so the view is not rendered again).
  function syncHash() {
    const qs = new URLSearchParams();
    if (st.value) qs.set("status", st.value);
    if (pw.value) qs.set("pathway", pw.value);
    if (q.value.trim()) qs.set("q", q.value.trim());
    if (ind.checked) qs.set("independent", "1");
    const s = qs.toString();
    history.replaceState(null, "", `#/translation${s ? `?${s}` : ""}`);
  }

  function filter() {
    const text = q.value.trim().toLowerCase();
    hits = rows.filter(
      (r) =>
        (!st.value || r.status === st.value) &&
        (!pw.value || r.pathway === pw.value) &&
        (!ind.checked || r.independent) &&
        (!text ||
          matches(r.mouse_claim, r.text, text) ||
          (r.pairs || []).some((p) => matches(p.human_claim, p.text, text))),
    );
    for (const c of cards) c.setAttribute("aria-pressed", String(c.dataset.status === st.value));
    shown = 0;
    list.innerHTML = "";
    page();
    syncHash();
  }
  function page() {
    const next = hits.slice(shown, shown + PAGE);
    list.insertAdjacentHTML("beforeend", next.map(rowHTML).join(""));
    shown += next.length;
    n.textContent = `${fmt(hits.length)} findings, showing ${fmt(shown)}`;
    more.hidden = shown >= hits.length;
    if (!hits.length) list.innerHTML = `<p class="none">No finding matches.</p>`;
  }
  for (const c of cards)
    c.addEventListener("click", () => {
      st.value = st.value === c.dataset.status ? "" : c.dataset.status;
      filter();
    });
  let typing;
  q.addEventListener("input", () => {
    clearTimeout(typing);
    typing = setTimeout(filter, 150);
  });
  st.addEventListener("change", filter);
  pw.addEventListener("change", filter);
  ind.addEventListener("change", filter);
  more.addEventListener("click", page);
  filter();
}
