import { load, fmt, makeTypeColor } from "../data.js";
import { entityLabel } from "./graph-model.js";

// The Claims tab: every claim of the domain as a card that tells the story
// claim -> experiment (system / perturbation / measurement) -> quoted passage
// (with its page) -> paper.
//
// URL params (#/claims?...):
//   claim=<id>  show that one claim (highlighted); a chip removes the filter.
//   paper=<key> only the claims of that paper.
//   q=<text>    the search text. When q is the id of a graph entity (the
//               "Search all claims for X" links of the Graph tab), the view
//               shows the claims behind the arrows of that entity instead.
//
// claims.json is big (signaling: 265k claims, ~73 MB). It loads on the main
// thread through data.js load(), so the Matrix and Lenses views share the
// parsed copy. Search waits for a pause in typing, and the filtered rows are
// kept, so paging does not filter again.

const PAGE = 40; // claims per page (flat)
const GPAGE = 25; // groups per page (grouped)
const QUOTES_SHOWN = 3; // quotes visible before the "show more" toggle
const PAPER_SELECT_MAX = 400; // more papers than this: no paper menu, only the chip
const TYPE_PAUSE = 180; // ms of no typing before the search runs
const UNCLASSIFIED = "(unclassified)";
const esc = (s) =>
  String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
// PDF-extracted quotes carry hard line breaks and soft hyphens — flatten them.
const norm = (s) => String(s ?? "").replace(/­/g, "").replace(/\s+/g, " ").trim();
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// "perturbation_type" -> "Perturbation type"
const axisLabel = (a) => {
  const t = a.replace(/_/g, " ");
  return t.charAt(0).toUpperCase() + t.slice(1);
};
const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
// Readout classes (tools/build_readouts.py). A claim carries `readout`,
// `delivery`, `perturbs_measurement` and `nucleic_acid_delivery` only when its domain has
// readouts/readouts.jsonl; `readout: null` is a failed answer.
const READOUT_LABELS = {
  no_construct_named: "No construct named",
  endogenous: "Endogenous",
  endogenous_knockin_tag: "Knock-in tag",
  ectopic_expression: "Ectopic expression",
  cell_free_or_in_vitro: "Cell-free / in vitro",
  not_stated: "Not stated",
};
const DELIVERY_LABELS = {
  transient_transfection: "transient transfection",
  viral_transduction: "viral transduction",
  stable_line_construct: "stable line / transgenic construct",
  none: "no delivery",
  not_stated: "delivery not stated",
};
const FAILED = "__failed";
// A boolean lens bucket (e.g. quantitative: true/false) reads as yes / no.
const bucketLabel = (b) => (b === true || b === "true" ? "yes" : b === false || b === "false" ? "no" : String(b));
const readoutLabel = (r) => READOUT_LABELS[r] || (r == null ? "Not classified (failed)" : r);
// "albeck2013:findings:000" -> "findings · 000"
const shortId = (c) => (c.id.startsWith(c.paper + ":") ? c.id.slice(c.paper.length + 1) : c.id).replace(":", " · ");

export async function render(root, params = {}) {
  // The router puts a new view into the same root when the user leaves this
  // tab. The loads below can take seconds, so check that this view still owns
  // the root before each write.
  const own = document.createElement("div");
  own.className = "claims-view";
  root.replaceChildren(own);
  const alive = () => own.isConnected;

  const meta = await load("meta").catch(() => null);
  if (!alive()) return;
  const total = meta && typeof meta.claims === "number" ? meta.claims : null;
  own.innerHTML = `
    <h1>Claims</h1>
    <div class="claims-loading" role="status">
      <div class="claims-bar" aria-hidden="true"><span></span></div>
      <p>Loading ${total != null ? fmt(total) + " " : ""}claims. ${total > 50000 ? "This domain is large, so this can take some seconds." : ""}</p>
    </div>`;

  // A ?q that names a graph entity needs graph.json (cached when the user
  // comes from the Graph tab).
  const graphP = params.q ? load("graph").catch(() => null) : Promise.resolve(null);
  const [claims, papersById, graph] = await Promise.all([load("claims"), load("papers"), graphP]);
  if (!alive()) return;

  // The experiment triple's keys (system / perturbation / measurement) are the
  // cross-domain schema; the words shown are the domain's own (meta.experiment
  // .labels, e.g. "Model & method" for an ML corpus), with the glossary the
  // extractor read them by as a tooltip. Both fall back to the bare key.
  const expLabels = (meta && meta.experiment && meta.experiment.labels) || {};
  const expGloss = (meta && meta.experiment && meta.experiment.glossary) || {};
  const papers = [...new Set(claims.map((c) => c.paper))].sort();
  const verdicts = [...new Set(claims.map((c) => c.verdict).filter(Boolean))].sort();
  const axes = [...new Set(claims.flatMap((c) => Object.keys(c.buckets || {})))].sort();
  // One stable colour per lens axis — the same helper the graph uses for node
  // types, so an axis looks the same here, on Lenses and on Overview.
  const axisColor = makeTypeColor(axes);
  // The Readout filter appears only when some claim carries a readout class.
  const hasReadouts = claims.some((c) => "readout" in c);
  // Options in the order of READOUT_LABELS; a failed answer last.
  const seenReadouts = new Set(
    claims.filter((c) => "readout" in c).map((c) => (c.readout == null ? FAILED : c.readout)),
  );
  const readoutClasses = [
    ...Object.keys(READOUT_LABELS),
    ...[...seenReadouts].filter((r) => r !== FAILED && !(r in READOUT_LABELS)).sort(),
    FAILED,
  ].filter((r) => seenReadouts.has(r));
  const paperMenu = papers.length <= PAPER_SELECT_MAX;

  // Filter state. `target` is the ?claim deep link: it filters to that claim
  // (`one`) and stays highlighted after the filter is removed.
  const target = params.claim || "";
  let one = target,
    q = params.q || "",
    paper = params.paper || "",
    verdict = "",
    readout = "",
    group = "",
    page = 0,
    entity = null; // {label, ids: Set of claim ids}

  // ?q=<entity id>: the claims behind the arrows of that entity.
  if (q && graph && Array.isArray(graph.nodes)) {
    const node = graph.nodes.find((n) => n.id === q);
    if (node) {
      const ids = new Set();
      for (const e of graph.edges || []) {
        if (e.source !== q && e.target !== q) continue;
        if (e.claim_id) ids.add(e.claim_id);
        for (const x of e.claim_ids || []) ids.add(x);
      }
      const L = entityLabel(node);
      entity = { label: L.sub ? `${L.main} (${L.sub})` : L.main, ids };
      q = "";
    }
  }

  const groupOptions = [
    ["", "No grouping"],
    ["paper", "Paper"],
    ["verdict", "Verdict"],
    ...axes.map((a) => [`axis:${a}`, axisLabel(a)]),
  ];

  own.innerHTML = `
    <h1>Claims</h1>
    <p class="lead">${fmt(claims.length)} claims from ${fmt(papers.length)} papers. Each card shows a claim,
      the experiment behind it, and the passages of the paper it rests on. A model checked each
      claim against those passages and gave a verdict.</p>
    <div class="toolbar claims-toolbar">
      <input type="search" id="q" aria-label="Search the claims" autocomplete="off" spellcheck="false"
        placeholder="Search claim text, quotes or paper titles…" value="${esc(q)}" />
      ${
        paperMenu
          ? `<select id="paper" aria-label="Paper"><option value="">All papers</option>${papers
              .map((p) => `<option value="${esc(p)}"${p === paper ? " selected" : ""}>${esc(p)}</option>`)
              .join("")}</select>`
          : ""
      }
      <select id="verdict" aria-label="Verdict"><option value="">All verdicts</option>${verdicts
        .map((v) => `<option value="${esc(v)}">${esc(cap(v))}</option>`)
        .join("")}</select>
      ${
        hasReadouts
          ? `<select id="readout" aria-label="Readout" title="How the result was measured (readout class)"><option value="">Every readout</option><option value="flagged">Readout from a construct (may perturb)</option><option value="delivered">Transfected or transduced cells</option>${readoutClasses
              .map((r) => `<option value="${esc(r)}">${esc(readoutLabel(r === FAILED ? null : r))}</option>`)
              .join("")}</select>`
          : ""
      }
      <label class="group-by">Group by
        <select id="group">${groupOptions
          .map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`)
          .join("")}</select>
      </label>
    </div>
    <div class="claims-status">
      <span class="count" id="count" aria-live="polite"></span>
      <span class="claims-active" id="active"></span>
    </div>
    <div id="list"></div>
    <div class="pager">
      <button class="btn" id="prev">← Prev</button>
      <span class="muted" id="pageinfo"></span>
      <button class="btn" id="next">Next →</button>
    </div>`;

  const $ = (s) => own.querySelector(s);
  const list = $("#list");
  const titleOf = (key) => (papersById[key] || {}).title || "";

  // Two stages, each kept until its input changes: `base` = the rows that
  // pass the menus and chips; `rows` = base rows that also match the search.
  // A search that only adds letters to the last one filters the last result,
  // so each key press while typing costs less (one full pass on signaling
  // takes ~0.1-0.4 s).
  let base = null,
    rows = null,
    rowsNeedle = "";
  const filtered = () => {
    if (rows) return rows;
    if (!base) {
      base = baseRows();
      rowsNeedle = "";
    }
    const needle = q.trim().toLowerCase();
    if (!needle) {
      rowsNeedle = "";
      return (rows = base);
    }
    const from = rowsNeedle && needle.includes(rowsNeedle) && lastRows ? lastRows : base;
    const re = new RegExp(reEsc(needle), "i");
    // Paper titles are tested once per search, not once per claim.
    const titleHit = new Set();
    for (const p of papers) if (re.test(titleOf(p)) || re.test(p)) titleHit.add(p);
    rows = from.filter(
      (c) =>
        titleHit.has(c.paper) ||
        re.test(c.text) ||
        re.test(c.id) ||
        (c.quotes || []).some((qq) => re.test(qq.quote || "")),
    );
    rowsNeedle = needle;
    lastRows = rows;
    return rows;
  };
  let lastRows = null;
  const baseRows = () =>
    claims.filter((c) => {
      if (one && c.id !== one) return false;
      if (entity && !entity.ids.has(c.id)) return false;
      if (paper && c.paper !== paper) return false;
      if (verdict && c.verdict !== verdict) return false;
      if (readout === "flagged" && c.perturbs_measurement !== true) return false;
      if (readout === "delivered" && c.nucleic_acid_delivery !== true) return false;
      if (readout === FAILED && !("readout" in c && c.readout == null)) return false;
      if (readout && readout !== "flagged" && readout !== "delivered" && readout !== FAILED && c.readout !== readout) return false;
      return true;
    });

  function sourceLine(c) {
    const p = papersById[c.paper];
    if (!p) return `<div class="src"><span class="src-k">Paper</span><span class="mono">${esc(c.paper)}</span></div>`;
    const href = p.doi ? `https://doi.org/${p.doi}` : p.url;
    const title = href
      ? `<a class="src-title" href="${esc(href)}" target="_blank" rel="noopener" title="Open the paper (new tab)">${esc(p.title)}<span class="ext" aria-hidden="true"> ↗</span></a>`
      : `<span class="src-title">${esc(p.title)}</span>`;
    const where = [p.journal, p.year].filter(Boolean).join(", ");
    return `<div class="src"><span class="src-k">Paper</span><span>${title}${where ? `<span class="muted"> · ${esc(where)}</span>` : ""}</span></div>`;
  }

  function card(c) {
    const lenses = Object.entries(c.buckets || {})
      .map(
        ([a, b]) =>
          `<span class="chip lens" style="--ax:${axisColor(a)}"><span class="dot"></span><span class="k">${esc(axisLabel(a))}</span>${esc(bucketLabel(b))}</span>`,
      )
      .join("");
    // The "quantitative" chip repeats a quantitative lens that says the same.
    const qLens = (c.buckets || {}).quantitative;
    const quantShown = qLens === true || qLens === "true";
    const quotes = (c.quotes || []).map(
      (qq, i) =>
        `<blockquote${i >= QUOTES_SHOWN ? ' class="extra"' : ""}><span class="qt">${esc(norm(qq.quote))}</span>${
          qq.page != null ? `<span class="pg">p. ${esc(qq.page)}</span>` : ""
        }</blockquote>`,
    );
    const hidden = Math.max(0, quotes.length - QUOTES_SHOWN);
    const more = hidden
      ? `<button type="button" class="more" data-more="${hidden}" aria-expanded="false">Show ${hidden} more quote${hidden > 1 ? "s" : ""}</button>`
      : "";
    const note = c.verdict_note
      ? `<div class="note v-${esc(c.verdict || "")}"><span class="k">Checker</span><span>${esc(c.verdict_note)}</span></div>`
      : "";
    // Two flags (tools/build_readouts.py): the readout comes from a construct;
    // DNA, RNA or a virus went into the measured cells. One tooltip for both.
    const roTip = esc(
      [
        `Readout: ${readoutLabel(c.readout)}`,
        `Delivery: ${DELIVERY_LABELS[c.delivery] || c.delivery || "?"}`,
        c.readout_evidence ? `Evidence: "${norm(c.readout_evidence)}"` : "",
      ]
        .filter(Boolean)
        .join("\n"),
    );
    const perturbs =
      (c.perturbs_measurement
        ? `<span class="chip readout-flag" title="${roTip}">readout may perturb</span>`
        : "") +
      (c.nucleic_acid_delivery
        ? `<span class="chip readout-flag soft" title="${roTip}">transfected / transduced</span>`
        : "");
    const exp = c.experiment;
    const experiment =
      exp && (exp.system || exp.perturbation || exp.measurement)
        ? `<dl class="exp">${["system", "perturbation", "measurement"]
            .filter((k) => exp[k])
            .map((k) => `<div><dt title="${esc(expGloss[k] || "")}">${esc(expLabels[k] || k)}</dt><dd>${esc(exp[k])}</dd></div>`)
            .join("")}</dl>`
        : "";
    const tags = lenses + (c.quantitative && !quantShown ? `<span class="chip quant" title="Carries a number">quantitative</span>` : "");
    return `<article class="claim${c.id === target ? " target" : ""}" id="claim-${esc(c.id)}">
      <div class="head">
        <button type="button" class="paper mono" data-paper="${esc(c.paper)}" title="Show only the claims of this paper">${esc(c.paper)}</button>
        <span class="cid mono">${esc(shortId(c))}</span>
        ${perturbs}
        ${c.verdict ? `<span class="chip verdict v-${esc(c.verdict)}" title="Verdict of the model that checked the claim against its quotes">${esc(c.verdict)}</span>` : ""}
      </div>
      <p class="txt">${esc(c.text)}</p>
      ${note}
      ${experiment}
      ${quotes.length ? `<div class="evidence">${quotes.join("")}${more}</div>` : `<p class="none">No quote for this claim.</p>`}
      ${sourceLine(c)}
      ${tags ? `<div class="tags">${tags}</div>` : ""}
    </article>`;
  }

  // Group key + display label for the active grouping mode. Keys are strings
  // (a boolean bucket such as quantitative: false is "false", not unclassified).
  const groupKey = (c) => {
    if (group === "paper") return c.paper;
    if (group === "verdict") return c.verdict || UNCLASSIFIED;
    const b = (c.buckets || {})[group.slice(5)];
    return b == null || b === "" ? UNCLASSIFIED : String(b);
  };
  const groupLabel = (key) => {
    if (group === "paper" && papersById[key])
      return `<span class="mono">${esc(key)}</span> <span class="g-title">${esc(papersById[key].title)}</span>`;
    if (key === UNCLASSIFIED) return `<span class="g-name">${esc(key)}</span>`;
    return `<span class="g-name">${esc(group === "verdict" ? cap(key) : group === "paper" ? key : bucketLabel(key))}</span>`;
  };

  // The active filters that have no menu of their own, as removable chips.
  function drawActive() {
    const chips = [];
    if (one) {
      const c = claims.find((x) => x.id === one);
      chips.push(`<button type="button" class="chip claims-filter" data-clear="one" aria-label="Remove the filter: one claim">One claim: <span class="mono">${esc(one)}</span><span class="x" aria-hidden="true">×</span></button>`);
      if (c && !paper)
        chips.push(`<button type="button" class="claims-more" data-paperof="${esc(c.paper)}">All claims of this paper</button>`);
    }
    if (entity)
      chips.push(`<button type="button" class="chip claims-filter" data-clear="entity" aria-label="Remove the filter: arrows of ${esc(entity.label)}">Arrows of ${esc(entity.label)}<span class="x" aria-hidden="true">×</span></button>`);
    if (paper && !paperMenu)
      chips.push(`<button type="button" class="chip claims-filter" data-clear="paper" aria-label="Remove the filter: paper ${esc(paper)}" title="${esc(titleOf(paper))}">Paper: <span class="mono">${esc(paper)}</span><span class="x" aria-hidden="true">×</span></button>`);
    $("#active").innerHTML = chips.join("");
  }

  const emptyHTML = () =>
    `<div class="claims-empty"><p>No claims match.</p>${
      q || one || entity || paper || verdict || readout
        ? `<button type="button" class="btn" data-clear="all">Clear the search and filters</button>`
        : ""
    }</div>`;

  let groups = new Map(); // group key -> rows, for lazy rendering on open

  function setPager(pages) {
    $("#pageinfo").textContent = `page ${fmt(page + 1)} of ${fmt(pages)}`;
    $("#prev").disabled = page === 0;
    $("#next").disabled = page >= pages - 1;
    $(".pager").hidden = pages <= 1;
  }

  function draw() {
    const rs = filtered();
    drawActive();
    const count = $("#count");
    const noun = rs.length === 1 ? "claim" : "claims";
    if (!group) {
      const pages = Math.max(1, Math.ceil(rs.length / PAGE));
      page = Math.min(page, pages - 1);
      count.textContent = rs.length === claims.length ? `${fmt(rs.length)} ${noun}` : `${fmt(rs.length)} ${noun} ${rs.length === 1 ? "matches" : "match"}`;
      setPager(pages);
      // A ?claim deep link needs no scroll: its card is the first one.
      list.innerHTML = rs.slice(page * PAGE, page * PAGE + PAGE).map(card).join("") || emptyHTML();
      return;
    }
    groups = new Map();
    for (const c of rs) {
      const k = groupKey(c);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(c);
    }
    // largest groups first; the unclassified bucket always last
    const keys = [...groups.keys()].sort((a, b) => {
      if (a === UNCLASSIFIED) return 1;
      if (b === UNCLASSIFIED) return -1;
      return groups.get(b).length - groups.get(a).length || a.localeCompare(b);
    });
    const pages = Math.max(1, Math.ceil(keys.length / GPAGE));
    page = Math.min(page, pages - 1);
    count.textContent = `${fmt(rs.length)} ${noun} in ${fmt(keys.length)} group${keys.length === 1 ? "" : "s"}`;
    setPager(pages);
    list.innerHTML =
      keys
        .slice(page * GPAGE, page * GPAGE + GPAGE)
        .map(
          (k) => `<details class="group" data-key="${esc(k)}">
            <summary>${groupLabel(k)}<span class="g-count">${fmt(groups.get(k).length)}</span></summary>
            <div class="g-body"></div>
          </details>`,
        )
        .join("") || emptyHTML();
  }

  // A filter change: filter again from page 1.
  // `facets` = false: only the search text changed, the base rows stay.
  const refilter = (facets = true) => {
    if (facets) base = lastRows = null;
    rows = null;
    page = 0;
    draw();
  };
  let typing = 0;
  $("#q").addEventListener("input", (e) => {
    clearTimeout(typing);
    typing = setTimeout(() => {
      if (!alive() || q === e.target.value) return;
      q = e.target.value;
      refilter(false);
    }, TYPE_PAUSE);
  });
  if (paperMenu)
    $("#paper").addEventListener("change", (e) => {
      paper = e.target.value;
      refilter();
    });
  $("#verdict").addEventListener("change", (e) => {
    verdict = e.target.value;
    refilter();
  });
  if (hasReadouts)
    $("#readout").addEventListener("change", (e) => {
      readout = e.target.value;
      refilter();
    });
  $("#group").addEventListener("change", (e) => {
    group = e.target.value;
    page = 0;
    draw();
  });
  const setPaper = (p) => {
    paper = p;
    if (paperMenu) $("#paper").value = p;
  };
  // Chip buttons: remove one filter, or all of them.
  own.addEventListener("click", (e) => {
    const b = e.target.closest("[data-clear], [data-paperof]");
    if (!b || !own.contains(b)) return;
    if (b.dataset.paperof) {
      setPaper(b.dataset.paperof);
      one = "";
    } else {
      const what = b.dataset.clear;
      if (what === "one" || what === "all") one = "";
      if (what === "entity" || what === "all") entity = null;
      if (what === "paper" || what === "all") setPaper("");
      if (what === "all") {
        q = verdict = readout = "";
        $("#q").value = "";
        $("#verdict").value = "";
        if (hasReadouts) $("#readout").value = "";
      }
    }
    refilter();
    $("#q").focus();
  });
  // A group's cards are rendered the first time it is opened, so grouping by
  // paper does not put every claim in the DOM at once.
  list.addEventListener(
    "toggle",
    (e) => {
      const d = e.target;
      if (!d.classList || !d.classList.contains("group") || !d.open) return;
      const body = d.querySelector(".g-body");
      if (body.childElementCount) return;
      body.innerHTML = (groups.get(d.dataset.key) || []).map(card).join("");
    },
    true,
  );
  // Delegated: a paper button filters to that paper; "show more" reveals the
  // remaining quotes of one card.
  list.addEventListener("click", (e) => {
    const pb = e.target.closest("button.paper");
    if (pb) {
      setPaper(pb.dataset.paper);
      one = "";
      refilter();
      window.scrollTo(0, 0);
      return;
    }
    const more = e.target.closest("button.more");
    if (more) {
      const open = more.closest(".claim").classList.toggle("expanded");
      const n = +more.dataset.more;
      more.setAttribute("aria-expanded", String(open));
      more.textContent = open ? "Show fewer quotes" : `Show ${n} more quote${n > 1 ? "s" : ""}`;
    }
  });
  $("#prev").addEventListener("click", () => {
    page--;
    draw();
    window.scrollTo(0, 0);
  });
  $("#next").addEventListener("click", () => {
    page++;
    draw();
    window.scrollTo(0, 0);
  });
  draw();
}
