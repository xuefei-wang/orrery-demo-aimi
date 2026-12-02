// The landing page's domain map: one circle per domain (area ~ papers),
// placed so that similar domains sit close together.
//
// Similarity comes from data/domain-map.json (tools/build_domain_map.py):
// for each domain, its most similar domains by shared papers and shared
// entities. The layout is a small deterministic force simulation, run to
// the end before anything is drawn (no animation):
//   - a spring between each pair of neighbours, stronger for a higher score
//   - repulsion between every pair of circles, so they do not overlap
//   - a weak pull toward the anchor of the domain's field, so that a domain
//     with no neighbours still sits with its field
// Field anchors sit on an ellipse in an order that keeps related fields
// side by side. A field is drawn as a soft region behind its domains.

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// Field order around the ellipse: neighbours in this list are neighbours on the map.
const FIELD_ORDER = ["life", "medicine", "ml-computing", "math-theory", "social", "physical", "earth-space"];
// Quiet, distinct field tints (validated by eye on both themes). The field
// labels use them as text colour; the domain labels do not.
const FIELD_TINT = ["#2f8f83", "#c0623b", "#5b6fd1", "#8a6bbf", "#a8862a", "#3d84b8", "#5e9e4f", "#8b8f96"];

// A short title for a map label: cut words like "Machine Learning for".
export const shortTitle = (t) =>
  String(t)
    .replace(/^Machine Learning (for|on) /i, "ML · ")
    .replace(/^Models of /i, "")
    .replace(/ and /g, " & ");

// Seeded pseudo-random numbers, so every visit draws the same map.
function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

const REPEL = 120; // long-range repulsion strength
const PULL = 0.03; // pull toward the field anchor

function layout(nodes, links, anchors, W, H) {
  const rand = rng(7);
  for (const n of nodes) {
    const a = anchors.get(n.field);
    n.x = a.x + (rand() - 0.5) * 80;
    n.y = a.y + (rand() - 0.5) * 80;
    n.vx = 0;
    n.vy = 0;
  }
  const maxScore = Math.max(1e-9, ...links.map((l) => l.score));
  const ITER = 500;
  for (let it = 0; it < ITER; it++) {
    const alpha = 1 - it / ITER;
    // Springs between neighbours.
    for (const l of links) {
      const a = l.a, b = l.b;
      const dx = b.x - a.x, dy = b.y - a.y;
      const d = Math.hypot(dx, dy) || 1;
      const rest = a.r + b.r + 26;
      const k = 0.02 + 0.08 * (l.score / maxScore);
      const f = ((d - rest) / d) * k * alpha;
      a.vx += dx * f; a.vy += dy * f;
      b.vx -= dx * f; b.vy -= dy * f;
    }
    // Repulsion between every pair, plus a hard push when circles overlap.
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i], b = nodes[j];
        let dx = b.x - a.x, dy = b.y - a.y;
        let d2 = dx * dx + dy * dy;
        if (d2 < 1e-6) { dx = rand() - 0.5; dy = rand() - 0.5; d2 = dx * dx + dy * dy; }
        const d = Math.sqrt(d2);
        // Weak long-range repulsion (a push of ~REPEL/d px), plus a hard push on overlap.
        let f = d < 160 ? (REPEL / d2) * alpha : 0;
        const min = a.r + b.r + 8;
        if (d < min) f += ((min - d) / d) * 0.5;
        a.vx -= dx * f; a.vy -= dy * f;
        b.vx += dx * f; b.vy += dy * f;
      }
    }
    // Pull toward the field anchor, and keep inside the frame.
    for (const n of nodes) {
      const a = anchors.get(n.field);
      n.vx += (a.x - n.x) * PULL * alpha;
      n.vy += (a.y - n.y) * PULL * alpha;
      const v = Math.hypot(n.vx, n.vy);
      if (v > 12) { n.vx *= 12 / v; n.vy *= 12 / v; }
      n.x += n.vx; n.y += n.vy;
      n.vx *= 0.6; n.vy *= 0.6;
      n.x = Math.max(n.r + 8, Math.min(W - n.r - 8, n.x));
      n.y = Math.max(n.r + 22, Math.min(H - n.r - 8, n.y));
    }
  }
}

// Greedy label placement: biggest domains first; a label that would overlap
// a placed label or a foreign circle is left to the hover tooltip.
function placeLabels(nodes, W, H, taken = []) {
  const boxes = [...taken];
  const hit = (b) => boxes.some((o) => b.x < o.x + o.w && b.x + b.w > o.x && b.y < o.y + o.h && b.y + b.h > o.y);
  const overCircle = (b, self) =>
    nodes.some((n) => n !== self && n.x + n.r > b.x && n.x - n.r < b.x + b.w && n.y + n.r > b.y && n.y - n.r < b.y + b.h);
  // Pass 1 tries the four sides for every domain, biggest first. Pass 2 tries
  // the diagonals, only for the domains that pass 1 left without a label.
  const sorted = [...nodes].sort((a, b) => b.r - a.r);
  for (const n of sorted) n.label = null;
  for (const pass of [0, 1]) {
    for (const n of sorted) {
      if (n.label) continue;
      const text = shortTitle(n.title);
      const w = text.length * 6.1 + 4, h = 14, d = n.r * 0.7;
      const tries = pass === 0 ? [
        { x: n.x - w / 2, y: n.y + n.r + 2, anchor: "middle", tx: n.x, ty: n.y + n.r + 12 },
        { x: n.x - w / 2, y: n.y - n.r - 16, anchor: "middle", tx: n.x, ty: n.y - n.r - 5 },
        { x: n.x + n.r + 3, y: n.y - 7, anchor: "start", tx: n.x + n.r + 4, ty: n.y + 4 },
        { x: n.x - n.r - 3 - w, y: n.y - 7, anchor: "end", tx: n.x - n.r - 4, ty: n.y + 4 },
      ] : [
        { x: n.x + d, y: n.y - d - 14, anchor: "start", tx: n.x + d + 1, ty: n.y - d - 3 },
        { x: n.x + d, y: n.y + d, anchor: "start", tx: n.x + d + 1, ty: n.y + d + 11 },
        { x: n.x - d - w, y: n.y - d - 14, anchor: "end", tx: n.x - d - 1, ty: n.y - d - 3 },
        { x: n.x - d - w, y: n.y + d, anchor: "end", tx: n.x - d - 1, ty: n.y + d + 11 },
        ...[-14, 14, -28, 28].flatMap((dy) => [
          { x: n.x + n.r + 3, y: n.y - 7 + dy, anchor: "start", tx: n.x + n.r + 4, ty: n.y + 4 + dy },
          { x: n.x - n.r - 3 - w, y: n.y - 7 + dy, anchor: "end", tx: n.x - n.r - 4, ty: n.y + 4 + dy },
        ]),
      ];
      for (const t of tries) {
        const b = { x: t.x, y: t.y, w, h };
        if (b.x < 2 || b.x + b.w > W - 2 || b.y < 2 || b.y + b.h > H - 2) continue;
        if (!hit(b) && !overCircle(b, n)) { boxes.push(b); n.label = { ...t, text }; break; }
      }
    }
  }
}

// Draw the map into `el`. `domains` = shown domain rows (name, title, stats);
// `fieldOf` = Map name -> field id; `fields` = [{id, title}];
// `neighbours` = {name: [[other, score], ...]}. Returns {highlight(names|null)}.
export function renderDomainMap(el, { domains, fieldOf, fields, neighbours }) {
  const W = Math.max(720, el.clientWidth || 1200);
  // The circles and labels have a fixed size, so a narrow map needs more
  // height to keep about the same area (~700k px²) and not crowd.
  const H = Math.round(Math.min(760, Math.max(480, W * 0.52, 700000 / W)));
  const order = [...FIELD_ORDER.filter((id) => fields.some((f) => f.id === id)),
    ...fields.map((f) => f.id).filter((id) => !FIELD_ORDER.includes(id))];
  // "" = the domains that no field names. It gets an anchor only when such a
  // domain exists; else an empty anchor pushes the real fields off centre.
  if (domains.some((d) => !fields.some((f) => f.id === fieldOf.get(d.name)))) order.push("");
  const anchors = new Map();
  order.forEach((id, i) => {
    // One field (a small site, such as a demo) sits in the middle.
    const rad = order.length > 1 ? 0.33 : 0;
    const t = (i / order.length) * 2 * Math.PI - Math.PI / 2;
    anchors.set(id, { x: W / 2 + Math.cos(t) * W * rad, y: H / 2 + Math.sin(t) * H * rad });
  });
  const tint = new Map(order.map((id, i) => [id, FIELD_TINT[i % FIELD_TINT.length]]));
  const maxP = Math.max(1, ...domains.map((d) => d.stats?.papers || 0));
  const nodes = domains.map((d) => ({
    name: d.name,
    title: d.title || d.name,
    papers: d.stats?.papers || 0,
    field: anchors.has(fieldOf.get(d.name)) ? fieldOf.get(d.name) : "",
    r: 4 + 22 * Math.sqrt((d.stats?.papers || 0) / maxP),
  }));
  const byName = new Map(nodes.map((n) => [n.name, n]));
  const seen = new Set();
  const links = [];
  for (const [a, list] of Object.entries(neighbours || {})) {
    for (const [b, score] of list) {
      const key = a < b ? `${a}|${b}` : `${b}|${a}`;
      if (seen.has(key) || !byName.has(a) || !byName.has(b)) continue;
      seen.add(key);
      links.push({ a: byName.get(a), b: byName.get(b), score });
    }
  }
  layout(nodes, links, anchors, W, H);

  // Field names go on the OUTER side of their region: past the field's
  // outermost domain, on the line from the map centre through the field's
  // centre, so no domain covers them. Their boxes are reserved before the
  // domain labels are placed.
  const cxAll = nodes.reduce((s, n) => s + n.x, 0) / nodes.length;
  const cyAll = nodes.reduce((s, n) => s + n.y, 0) / nodes.length;
  const fieldLabels = new Map();
  const taken = [];
  // A map of one field gets no field name: it would sit in the middle of the
  // domains, and the list below already names the field.
  for (const id of order.length > 1 ? order : []) {
    const ms = nodes.filter((n) => n.field === id);
    if (!ms.length || !id) continue;
    const fx = ms.reduce((s, n) => s + n.x, 0) / ms.length;
    const fy = ms.reduce((s, n) => s + n.y, 0) / ms.length;
    let ux = fx - cxAll, uy = fy - cyAll;
    const len = Math.hypot(ux, uy) || 1;
    ux /= len; uy /= len;
    const reach = Math.max(...ms.map((n) => (n.x - fx) * ux + (n.y - fy) * uy + n.r)) + 34;
    const title = (fields.find((f) => f.id === id) || {}).title || id;
    const w = title.length * 8.2;
    // Step outward, and up or down, until the label box clears every circle
    // and every field label placed before it; else keep the first position.
    const clamp = (d, dy) => ({
      x: Math.max(w / 2 + 4, Math.min(W - w / 2 - 4, fx + ux * d)),
      y: Math.max(16, Math.min(H - 8, fy + uy * d + dy)),
    });
    const clear = (p) =>
      !nodes.some((n) => n.x + n.r + 3 > p.x - w / 2 && n.x - n.r - 3 < p.x + w / 2 && n.y + n.r + 3 > p.y - 14 && n.y - n.r - 3 < p.y + 6) &&
      !taken.some((o) => p.x - w / 2 < o.x + o.w && p.x + w / 2 > o.x && p.y - 14 < o.y + o.h && p.y + 6 > o.y);
    // Last resort: just above or below the field's cluster.
    const top = Math.min(...ms.map((n) => n.y - n.r)) - 10;
    const bottom = Math.max(...ms.map((n) => n.y + n.r)) + 22;
    const cx = Math.max(w / 2 + 4, Math.min(W - w / 2 - 4, fx));
    const fallbacks = [{ x: cx, y: Math.max(16, top) }, { x: cx, y: Math.min(H - 8, bottom) }];
    let p = clamp(reach, 0);
    search: {
      for (let step = 0; step <= 10; step++) {
        for (const dy of [0, -20, 20, -40, 40, -60, 60]) {
          const q = clamp(reach + step * 14, dy);
          if (clear(q)) { p = q; break search; }
        }
      }
      for (const q of fallbacks) if (clear(q)) { p = q; break search; }
    }
    const { x, y } = p;
    fieldLabels.set(id, { x, y, title, id });
    taken.push({ x: x - w / 2, y: y - 14, w, h: 20 });
  }
  placeLabels(nodes, W, H, taken);

  // Field regions: the union of a soft blob around each of the field's
  // domains (one group opacity, so overlaps do not darken).
  const regions = order.map((id) => {
    const ms = nodes.filter((n) => n.field === id);
    if (!ms.length || !id) return "";
    const blobs = ms.map((n) => `<circle cx="${n.x.toFixed(1)}" cy="${n.y.toFixed(1)}" r="${(n.r + 26).toFixed(1)}"></circle>`).join("");
    return `<g class="dm-field"><g class="dm-blob" fill="${tint.get(id)}">${blobs}</g></g>`;
  }).join("");
  const fieldText = [...fieldLabels.values()].map((fl) =>
    `<text class="dm-field-label" x="${fl.x.toFixed(1)}" y="${fl.y.toFixed(1)}" text-anchor="middle" fill="${tint.get(fl.id)}">${esc(fl.title)}</text>`).join("");
  const maxScore = Math.max(1e-9, ...links.map((l) => l.score));
  const linkSvg = links.map((l, i) =>
    `<line class="dm-link" data-i="${i}" x1="${l.a.x.toFixed(1)}" y1="${l.a.y.toFixed(1)}" x2="${l.b.x.toFixed(1)}" y2="${l.b.y.toFixed(1)}" style="stroke-width:${(0.6 + 2.4 * l.score / maxScore).toFixed(2)}"></line>`).join("");
  const nodeSvg = nodes.map((n) => {
    const lab = n.label
      ? `<text class="dm-label" x="${n.label.tx.toFixed(1)}" y="${n.label.ty.toFixed(1)}" text-anchor="${n.label.anchor}">${esc(n.label.text)}</text>`
      : "";
    return `<a class="dm-node" href="./${encodeURIComponent(n.name)}/#/graph" tabindex="-1" data-name="${esc(n.name)}" aria-label="${esc(n.title)}, ${n.papers} papers">
      <circle cx="${n.x.toFixed(1)}" cy="${n.y.toFixed(1)}" r="${n.r.toFixed(1)}" style="--tint:${tint.get(n.field)}"></circle>${lab}</a>`;
  }).join("");
  // Crop the frame to the drawing (circles, field regions and labels), so a
  // map of a few domains has no wide empty band above or below it.
  const ys = nodes.flatMap((n) => [n.y - n.r - 26, n.y + n.r + 26]);
  for (const n of nodes) if (n.label) ys.push(n.label.ty - 12, n.label.ty + 4);
  for (const fl of fieldLabels.values()) ys.push(fl.y - 16, fl.y + 6);
  const y0 = Math.max(0, Math.min(...ys) - 8);
  const vh = Math.min(H, Math.max(...ys) + 8) - y0;
  el.innerHTML = `<svg class="dm-svg" viewBox="0 ${y0.toFixed(1)} ${W} ${vh.toFixed(1)}" width="100%" role="img" aria-label="Map of domains; close domains share papers and entities. The list of domains below has the same links.">
      <g class="dm-fields">${regions}</g><g class="dm-links">${linkSvg}</g><g class="dm-nodes">${nodeSvg}</g><g class="dm-field-labels">${fieldText}</g></svg>
    <div class="dm-tip" hidden></div>`;

  const svg = el.querySelector(".dm-svg");
  const tip = el.querySelector(".dm-tip");
  const nodeEls = new Map([...el.querySelectorAll(".dm-node")].map((a) => [a.dataset.name, a]));
  const linkEls = [...el.querySelectorAll(".dm-link")];
  const fmtN = (n) => n.toLocaleString("en-US");
  const titleOf = (name) => byName.get(name)?.title || name;

  function focus(name) {
    svg.classList.toggle("dm-hover", !!name);
    // The domain, its lines, and the domain at the other end of each line.
    const on = new Set(name ? [name] : []);
    linkEls.forEach((ln, i) => {
      const hit = !!name && (links[i].a.name === name || links[i].b.name === name);
      ln.classList.toggle("on", hit);
      if (hit) { on.add(links[i].a.name); on.add(links[i].b.name); }
    });
    for (const [n, a] of nodeEls) a.classList.toggle("on", on.has(n));
    if (!name) { tip.hidden = true; return; }
    const n = byName.get(name);
    const near = (neighbours[name] || []).slice(0, 3).map(([b]) => esc(shortTitle(titleOf(b)))).join(", ");
    tip.innerHTML = `<strong>${esc(n.title)}</strong><span>${fmtN(n.papers)} papers</span>${near ? `<span class="muted">Near: ${near}</span>` : `<span class="muted">Shares little with other domains</span>`}`;
    const box = svg.getBoundingClientRect(), s = box.width / W;
    tip.style.left = `${Math.min(box.width - 240, Math.max(0, n.x * s + n.r * s + 8))}px`;
    tip.style.top = `${Math.max(0, (n.y - y0) * s - 20)}px`;
    tip.hidden = false;
  }
  svg.addEventListener("mouseover", (ev) => { const a = ev.target.closest(".dm-node"); focus(a ? a.dataset.name : ""); });
  svg.addEventListener("mouseleave", () => focus(""));

  return {
    // Dim every domain that the filter box leaves out (null = show all),
    // and every line that does not join two domains that stay.
    highlight(names) {
      for (const [n, a] of nodeEls) a.classList.toggle("dm-out", !!names && !names.has(n));
      linkEls.forEach((ln, i) => ln.classList.toggle("dm-out", !!names && !(names.has(links[i].a.name) && names.has(links[i].b.name))));
    },
  };
}

// Order the domains of one group so that each card follows a similar one:
// start at the biggest domain, then always take the remaining domain most
// similar to any domain already placed (ties and strangers: by size).
export function adjacencyOrder(group, neighbours) {
  const left = new Map(group.map((d) => [d.name, d]));
  const score = (a, b) => ((neighbours[a] || []).find(([n]) => n === b) || [null, 0])[1] ||
    ((neighbours[b] || []).find(([n]) => n === a) || [null, 0])[1];
  const size = (d) => d.stats?.papers || 0;
  const out = [];
  while (left.size) {
    let best = null, bestS = -1;
    for (const d of left.values()) {
      const s = out.length ? Math.max(...out.slice(-3).map((p) => score(p.name, d.name))) : 0;
      if (s > bestS || (s === bestS && size(d) > size(best))) { best = d; bestS = s; }
    }
    out.push(best);
    left.delete(best.name);
  }
  return out;
}
