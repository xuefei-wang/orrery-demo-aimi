// All-domains page: a search over entity names that occur in two or more
// papers (matched by name over every domain), and a claim search over the
// domains' search.json files. Every string that comes from data goes through
// esc() before it enters HTML, and every string in a link goes through
// encodeURIComponent.
import { load, loadFrom, fmt } from "../data.js";
import { entityLabel } from "./graph-model.js";

const ENTITY_HITS = 50; // entity names shown per query
const CLAIM_HITS = 200; // the claim search stops at this many hits
const DOMAIN_STEP = 10; // domains searched per "load more" click
const CLAIM_TEXT_MAX = 200; // search.json cuts claim text here (build_dashboard.py)
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const enc = encodeURIComponent;
const domainHref = (name, hash = "") => `../${enc(name)}/${hash}`;

export async function render(root, params = {}) {
  const [domains, entities, meta] = await Promise.all([
    load("domains"),
    load("entities"),
    load("meta").catch(() => ({})),
  ]);
  const byName = new Map(domains.map((s) => [s.name, s]));
  const domainTitle = (n) => (byName.get(n) || {}).title || n;

  // Examples for the empty page: the names found in the most domains.
  const examples = entities
    .filter((e) => e.name.length >= 3)
    .map((e) => ({ name: e.name, n: Object.keys(e.domains || {}).length }))
    .sort((a, b) => b.n - a.n || a.name.localeCompare(b.name))
    .slice(0, 6);
  const stat = (n, what, tip = "") =>
    n == null ? "" : `<span${tip ? ` title="${esc(tip)}"` : ""}><b>${fmt(n)}</b> ${what}</span>`;
  // meta.papers counts each paper once. The landing page adds up the counts of
  // the domains, so a paper in two domains counts twice there.
  const summed = domains.reduce((n, d) => n + (d.papers || 0), 0);
  const paperTip =
    summed > (meta.papers || 0)
      ? `A paper in two or more domains counts once here. The list of domains adds up each domain's papers (${fmt(summed)}).`
      : "";

  root.innerHTML = `
    <a class="fam-back" href="../">← List of domains</a>
    <h1>Search all domains</h1>
    <p class="lead">Find an entity or a claim in the evidence maps of every domain.
      Open an entity to see its arrows in that domain's graph. Open a claim to read
      its experiment and source passage.</p>
    <p class="fam-stats">${[stat(domains.length, "domains"), stat(meta.papers, paperTip ? "distinct papers" : "papers", paperTip), stat(meta.claims, "claims")].join("")}</p>
    <div class="fam-search">
      <label for="fam-q" class="fam-search-label">Search entities and claims</label>
      <input type="search" id="fam-q" placeholder="Search entities and claims…" value="${esc(params.q || "")}" autocomplete="off" spellcheck="false"/>
      <p class="fam-hint">Type a name or a phrase. Entities are names in two or more papers.
        Claims come from the supported claims of each domain.</p>
      ${
        examples.length
          ? `<p class="fam-examples"><span class="muted">In the most domains:</span> ${examples
              .map((e) => `<a href="#/search?q=${enc(e.name)}" data-q="${esc(e.name)}">${esc(e.name)}</a>`)
              .join(" · ")}</p>`
          : ""
      }
    </div>
    <div id="fam-results" hidden>
      <h2 class="fam-h">Entities <span class="fam-n" id="fam-entities-n"></span></h2>
      <div id="fam-entities" class="fam-list"></div>
      <h2 class="fam-h">Claims <span class="fam-n" id="fam-claims-n"></span></h2>
      <div id="fam-claims" class="fam-list" aria-live="polite"></div>
      <div id="fam-more"></div>
    </div>`;

  const qEl = root.querySelector("#fam-q");
  const resultsEl = root.querySelector("#fam-results");
  const entEl = root.querySelector("#fam-entities");
  const claimEl = root.querySelector("#fam-claims");
  const moreEl = root.querySelector("#fam-more");
  const entN = root.querySelector("#fam-entities-n");
  const claimN = root.querySelector("#fam-claims-n");
  let run = 0; // a newer query supersedes an older one that is still loading

  // Rank: an exact name first, then names that start with the query, then
  // the rest; inside each rank, the names in more papers first. A name is
  // matched both raw ("MTOR@9606") and as its clean label ("MTOR").
  const labelOf = (e) => entityLabel({ id: e.name, label: e.name, type: e.type });
  const matchEntities = (q) => {
    const needle = q.toLowerCase();
    const rank = (e) => {
      const names = [e.name.toLowerCase(), labelOf(e).main.toLowerCase()];
      if (names.some((s) => s === needle)) return 0;
      if (names.some((s) => s.startsWith(needle))) return 1;
      return 2;
    };
    return entities
      .filter((e) => e.name.toLowerCase().includes(needle))
      .map((e) => ({ e, r: rank(e) }))
      .sort((a, b) => a.r - b.r || (b.e.papers || 0) - (a.e.papers || 0) || a.e.name.localeCompare(b.e.name))
      .map((x) => x.e);
  };

  function renderEntities(hits, total) {
    entN.textContent = total ? fmt(total) : "";
    if (!hits.length) {
      entEl.innerHTML = `<p class="none">No entity matches.</p>`;
      return;
    }
    entEl.innerHTML =
      hits
        .map((e) => {
          const links = Object.keys(e.domains || {})
            .sort()
            .map(
              (m) =>
                `<a class="chip fam-dom" href="${domainHref(m, `#/graph?focus=${enc(e.name)}`)}" title="Open ${esc(e.name)} in the graph of ${esc(domainTitle(m))}">${esc(domainTitle(m))}<span class="fam-dom-n">${fmt(e.domains[m].papers)}</span></a>`,
            )
            .join("");
          const lab = labelOf(e);
          const name = `${esc(lab.main)}${lab.sub ? ` <span class="fam-sub">· ${esc(lab.sub)}</span>` : ""}`;
          return `<div class="fam-entity"><div class="fam-row"><span class="fam-name" title="${esc(e.name)}">${name}</span> <span class="fam-type">${esc(e.type)}</span>
            <span class="fam-papers">${fmt(e.papers)} papers</span></div><div class="fam-doms">${links}</div></div>`;
        })
        .join("") +
      (total > hits.length ? `<p class="fam-note">First ${hits.length} of ${fmt(total)} matches.</p>` : "");
  }

  // Domains to search: all of them when there are at most DOMAIN_STEP, else
  // the domains of the matched entities. "Load more" adds the next DOMAIN_STEP.
  async function searchClaims(q, order, mine) {
    const needle = q.toLowerCase();
    const hits = [];
    let searched = 0;
    let missing = 0;
    for (const name of order) {
      const rows = await loadFrom(name, "search").catch(() => null);
      if (mine !== run) return null;
      if (!rows) {
        missing += 1;
        continue;
      }
      searched += 1;
      for (const r of rows) {
        if ((r.text || "").toLowerCase().includes(needle)) {
          hits.push({ domain: name, ...r });
          if (hits.length >= CLAIM_HITS) return { hits, searched, missing, capped: true };
        }
      }
    }
    return { hits, searched, missing, capped: false };
  }

  async function update() {
    const q = qEl.value.trim();
    const mine = ++run;
    // Keep the query in the address, so a reload, the back button and a
    // shared link show the same search. replaceState fires no hashchange.
    const hash = q ? `#/search?q=${enc(q)}` : "#/search";
    if (location.hash !== hash) history.replaceState(null, "", hash);
    resultsEl.hidden = q.length < 2;
    if (q.length < 2) {
      entEl.innerHTML = "";
      claimEl.innerHTML = "";
      moreEl.innerHTML = "";
      return;
    }
    const matched = matchEntities(q);
    renderEntities(matched.slice(0, ENTITY_HITS), matched.length);

    const all = domains.map((s) => s.name);
    const picked =
      all.length <= DOMAIN_STEP
        ? all
        : all.filter((n) => matched.some((e) => e.domains && n in e.domains));
    const rest = all.filter((n) => !picked.includes(n));
    claimEl.innerHTML = `<p class="none">Searching ${picked.length} domain(s)…</p>`;
    claimN.textContent = "";
    moreEl.innerHTML = "";
    let order = picked;
    let pending = rest;

    const show = async () => {
      const res = await searchClaims(q, order, mine);
      if (!res) return;
      const note = `${fmt(res.hits.length)} claim(s)${res.capped ? ` (stopped at ${CLAIM_HITS})` : ""} in ${fmt(res.searched)} domain(s)${res.missing ? `, ${fmt(res.missing)} without a search file` : ""}`;
      claimN.textContent = res.hits.length ? fmt(res.hits.length) : "";
      claimEl.innerHTML = res.hits.length
        ? `<p class="fam-note">${note}</p>` +
          res.hits
            .map(
              (h) => `<a class="fam-claim" href="${domainHref(h.domain, `#/claims?claim=${enc(h.id)}`)}">
                <div class="fam-row"><span class="chip fam-dom">${esc(domainTitle(h.domain))}</span><span class="fam-key mono">${esc(h.key)}</span><span class="fam-open" aria-hidden="true">Open claim →</span></div>
                <div class="fam-text">${esc(h.text)}${(h.text || "").length >= CLAIM_TEXT_MAX ? "…" : ""}</div></a>`,
            )
            .join("")
        : `<p class="none">No claim matches. ${note}.</p>`;
      moreEl.innerHTML =
        pending.length && !res.capped
          ? `<button id="fam-more-btn" class="btn">Search ${fmt(Math.min(DOMAIN_STEP, pending.length))} more domain(s)</button>
             <span class="fam-n">${fmt(pending.length)} domain(s) not searched yet</span>`
          : "";
      const btn = moreEl.querySelector("#fam-more-btn");
      if (btn)
        btn.addEventListener("click", () => {
          order = [...order, ...pending.slice(0, DOMAIN_STEP)];
          pending = pending.slice(DOMAIN_STEP);
          claimEl.innerHTML = `<p class="none">Searching ${order.length} domain(s)…</p>`;
          show();
        });
    };
    await show();
  }

  let timer = 0;
  qEl.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(update, 200);
  });
  // An example link fills the box and searches at once (no route reload).
  for (const a of root.querySelectorAll(".fam-examples a[data-q]"))
    a.addEventListener("click", (ev) => {
      ev.preventDefault();
      qEl.value = a.dataset.q;
      qEl.focus();
      update();
    });
  if (qEl.value) update();
}
