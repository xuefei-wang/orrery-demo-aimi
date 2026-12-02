// The evidence fan of the Graph tab: one entity in the centre, the arrows
// into it on the left (upstream), the arrows out of it on the right
// (downstream), grouped by relation and sorted by papers per arrow.
//
// mountFan(el, data, opts) draws one SVG sized to `el` (taller when the rows
// need it; `el` scrolls). data: {id, label {main, sub}, typeName, up, down
// (graph-model.js fanSide), upPapers, downPapers, totalArrows, totalPapers,
// maxN, module}. opts: {labelOf(id), onFocus(id),
// onArrow({s, r, o}), onMore("up" | "down"), highlight: tripleKey | "",
// tripleKey(s, r, o), expanded: {up, down} (true: the side shows all its
// rows, and onMore collapses it again)}.
//
// The connectors are bundled by relation, so many rows do not make a wall
// of lines. Each row has a short stub into the spine of its relation group.
// One trunk per group runs to the centre card. The width of a trunk shows
// the number of arrows of that relation. All connectors have one colour.
// - A short fan (about one screen): the card is in the middle and each
//   trunk is a curve into the card. The curves keep the group order, so
//   they do not cross.
// - A tall fan ("Show all"): the card stays at the top. The trunks join one
//   bus per side, which runs down the gap like a river. Below each group the
//   bus gets thinner, because fewer arrows remain.
// Pointing at a row lights its stub and the route of its group to the card,
// and dims the other connectors.
import { esc, textWidth, clipToWidth, serifFamily } from "./atlas.js";

const relText = (r) => String(r).replace(/_/g, " ");

const LAB = 12.5; // row label font size
const SUB = 10; // organism tag font size
const GAPMIN = 56; // smallest gap between the rows and the card
const f1 = (v) => v.toFixed(1);

export function mountFan(el, data, opts) {
  const serif = serifFamily();
  const expanded = opts.expanded || {};
  let lastW = 0;

  function draw() {
    const t0 = performance.now();
    // A phone (narrow canvas): the card on top, then the upstream list, then
    // the downstream list, all in one column with no trunks.
    const narrow = (el.clientWidth || 900) < 560;
    const W = narrow ? Math.max(300, el.clientWidth) : Math.max(560, el.clientWidth || 900);
    const Hview = el.clientHeight || 700;
    lastW = el.clientWidth;
    const cx = W / 2;
    const L = data.label;
    // Focus card: as wide as its name, within bounds.
    const cardFs = L.main.length > 18 ? 15 : 22;
    const cardMain = clipToWidth(L.main, 220, cardFs, 600, { family: serif });
    const plural = (n, w) => `${n.toLocaleString()} ${w}${n === 1 ? "" : "s"}`;
    const stats = `${plural(data.totalArrows, "arrow")} · ${plural(data.totalPapers, "paper")}`;
    const cardW = Math.max(150, Math.min(260, Math.max(textWidth(cardMain, cardFs, 600, { family: serif }) + 40, textWidth(stats, 11) + 24)));
    const cardH = 92;
    // Row geometry: [label][count] -> stub -> spine -> trunk -> card, mirrored on the right.
    const countW = Math.max(16, textWidth(String(data.maxN.toLocaleString()), 11, 600)) + 2;
    const labOff = 8 + 6 + countW + 8;
    const half = W / 2 - cardW / 2 - 16;
    const rowsOf = (sd) => sd.groups.flatMap((g) => g.rows);
    const rowText = (oid) => opts.labelOf(oid);
    for (const sd of [data.up, data.down]) for (const r of rowsOf(sd)) r._other = sd === data.up ? r.s : r.o;
    // The widest label sets the column. With many rows, the 300 strongest
    // are a good sample: a longer label is clipped to the column anyway.
    const widest = (sd) => Math.max(0, ...rowsOf(sd).slice(0, 300).map((r) => {
      const R = rowText(r._other);
      return textWidth(R.main, LAB) + (R.sub ? 4 + textWidth(R.sub, SUB) : 0);
    }));
    const NCOL = 30; // narrow: left edge of the rows (the spine is left of it)
    const labMax = Math.max(60, Math.min(Math.max(widest(data.up), widest(data.down)), narrow ? W - NCOL - labOff - 12 : half - labOff - GAPMIN));
    const gap = Math.max(GAPMIN, Math.min(150, half - labOff - labMax));
    const tailLines = (sd, side) => (sd.rest ? (sd.restSingle ? 2.4 : 1.4) : expanded[side] && sd.n ? 1.4 : 0);
    // A long group repeats its header every REPEAT rows, so a reader who
    // scrolls into the middle still sees the relation and the position.
    const REPEAT = 50;
    const repeats = (g) => (g.rows.length > REPEAT + 10 ? Math.floor((g.rows.length - 1) / REPEAT) : 0);
    const lines = (sd, side) => sd.groups.reduce((a, g) => a + g.rows.length + 1.3 * (1 + repeats(g)), 0) + tailLines(sd, side);
    const top = 70, minBottom = Hview - 50;
    const maxLines = Math.max(lines(data.up, "up"), lines(data.down, "down"), 1);
    const rowH = narrow ? 22 : Math.max(18, Math.min(24, (minBottom - top) / maxLines));
    let H = Math.max(Hview, top + maxLines * rowH + 60);
    const bottom = H - 50;
    // A long list ("Show all") keeps the card at the top, so the card and the
    // strongest rows of both sides stay on the first screen.
    const tall = !narrow && H > Hview * 1.6;
    const fy = narrow ? 16 + cardH / 2 : tall ? top + cardH / 2 + 20 : Math.max(top + cardH / 2 + 20, (top + bottom) / 2);
    let cursor = fy + cardH / 2 + 28; // narrow: the top of the next side
    // Trunk width: the arrows of the relation, on one scale for both sides.
    // The floor of 40 keeps a group of 1 to 3 arrows thin on a small entity.
    const nMax = Math.max(40, data.up.n, data.down.n);
    const wOf = (n) => 1.3 + 8.7 * Math.min(1, n / nMax);
    let s = "", conn = "", route = "";
    for (let [sd, dir] of [[data.up, -1], [data.down, 1]]) {
      const side = dir < 0 ? "up" : "down";
      const sideDir = dir;
      // Narrow: both sides use the layout of the right side, one under the other.
      if (narrow) dir = 1;
      const colEdge = narrow ? NCOL : cx + dir * (cardW / 2 + gap);
      const inward = -dir;
      const stubX0 = colEdge + inward * 4, spineX = colEdge + inward * 14, busX = colEdge + inward * 30;
      const cardX = cx + dir * (cardW / 2);
      const anchor = dir < 0 ? "end" : "start";
      // Room for text that starts at colEdge and runs outward.
      const room = Math.max(60, dir < 0 ? colEdge - 12 : W - colEdge - 12);
      const total = lines(sd, side) * rowH;
      const headX = narrow ? 16 : colEdge;
      const headY = narrow ? cursor + 14 : top - 36;
      let y = narrow ? cursor + 64 : Math.max(top + rowH, fy - total / 2 + rowH);
      const trunks = [];
      let hotG = "";
      sd.groups.forEach((g, gi) => {
        const gk = `${side}${gi}`;
        y += rowH * 0.3;
        const ofN = g.rows.length < g.total ? `${g.rows.length} of ${g.total.toLocaleString()}` : g.total.toLocaleString();
        const relRoom = room - textWidth(ofN, 10.5) - 6;
        s += `<text class="gx-rel" x="${f1(colEdge)}" y="${f1(y)}" text-anchor="${anchor}">${esc(clipToWidth(relText(g.rel), relRoom, 13.5, 400, { family: serif, italic: true }))}<tspan class="gx-reln" dx="6">${ofN}</tspan></text>`;
        y += rowH;
        const yFirst = y - 5;
        const rep = repeats(g);
        g.rows.forEach((r, ri) => {
          if (rep && ri && ri % REPEAT === 0) {
            const span = `${(ri + 1).toLocaleString()}–${Math.min(ri + REPEAT, g.rows.length).toLocaleString()} of ${g.total.toLocaleString()}`;
            y += rowH * 0.3;
            s += `<text class="gx-rel gx-relrep" x="${f1(colEdge)}" y="${f1(y)}" text-anchor="${anchor}">${esc(clipToWidth(relText(g.rel), room - textWidth(span, 10.5) - 6, 13.5, 400, { family: serif, italic: true }))}<tspan class="gx-reln" dx="6">${span}</tspan></text>`;
            y += rowH;
          }
          const oid = r._other, R = rowText(oid), n = r.n;
          const key = opts.tripleKey(r.s, r.r, r.o);
          const hot = opts.highlight === key;
          if (hot) hotG = gk;
          const subW = R.sub ? 4 + textWidth(R.sub, SUB) : 0;
          const main = clipToWidth(R.main, Math.max(30, labMax - subW), LAB);
          const labX = colEdge + dir * labOff;
          const labW = textWidth(main, LAB) + subW;
          const arrowTitle = `${opts.labelOf(r.s).main} ${relText(r.r)} ${opts.labelOf(r.o).main}: ${n} paper${n === 1 ? "" : "s"}. Click to open the evidence.`;
          s += `<g class="gx-row${hot ? " gx-row-hot" : ""}" data-k="${esc(key)}" data-g="${gk}">`;
          // The connector side of the row (the count) opens the arrow.
          const ax0 = dir < 0 ? colEdge - labOff + 4 : colEdge;
          s += `<g class="gx-arr" data-a="${esc(key)}" role="button" tabindex="0" aria-label="${esc(arrowTitle)}"><title>${esc(arrowTitle)}</title>`;
          s += `<rect class="gx-rowbg" x="${f1(ax0)}" y="${f1(y - rowH + 5)}" width="${f1(labOff - 4)}" height="${f1(rowH - 2)}" rx="4"/>`;
          s += `<text class="gx-count${n >= 3 ? " gx-count3" : ""}" x="${f1(colEdge + dir * 14)}" y="${f1(y - 3)}" text-anchor="${anchor}">${n.toLocaleString()}</text>`;
          s += `</g>`;
          // The entity side of the row moves the focus.
          const ex0 = dir < 0 ? labX - labW - 4 : labX - 4;
          s += `<g class="gx-ent" data-focus="${esc(oid)}" role="button" tabindex="0" aria-label="Focus ${esc(R.full)}"><title>${esc(R.full)}. Click to focus it.</title>`;
          s += `<rect class="gx-rowbg" x="${f1(ex0)}" y="${f1(y - rowH + 5)}" width="${f1(labW + 8)}" height="${f1(rowH - 2)}" rx="4"/>`;
          const subT = R.sub ? `<tspan class="gx-sub" font-size="${SUB}">${dir < 0 ? "" : " "}${esc(R.sub)}${dir < 0 ? " " : ""}</tspan>` : "";
          s += `<text class="gx-elab" x="${f1(labX)}" y="${f1(y - 3)}" text-anchor="${anchor}" font-size="${LAB}">${dir < 0 ? subT : ""}${esc(main)}${dir > 0 ? subT : ""}</text>`;
          s += `</g></g>`;
          // A short stub from the row into the spine of its group.
          conn += `<path class="gx-stub${hot ? " gx-hotc" : ""}" data-k="${esc(key)}" d="M${f1(stubX0)},${f1(y - 5)}H${f1(spineX)}"/>`;
          y += rowH;
        });
        const yLast = y - rowH - 5;
        if (yLast > yFirst) conn += `<path class="gx-spine" data-g="${gk}" d="M${f1(spineX)},${f1(yFirst)}V${f1(yLast)}"/>`;
        trunks.push({ gk, w: wOf(g.total), n: g.total, y: tall ? yFirst : (yFirst + yLast) / 2 });
      });
      const hc = (gk) => (gk === hotG ? " gx-hotc" : "");
      if (narrow) {
        // No trunks: the card is above the lists.
      } else if (trunks.length && !tall) {
        // One curve per group into the card, stacked in group order.
        const pad = 3, avail = cardH - 24;
        const need = trunks.reduce((a, t) => a + t.w, 0) + pad * (trunks.length - 1);
        const k = need > avail ? avail / need : 1;
        let ye = fy - Math.min(need, avail) / 2;
        const mx = (spineX + cardX) / 2;
        for (const t of trunks) {
          const yc = ye + (t.w * k) / 2;
          ye += (t.w + pad) * k;
          const d = `M${f1(spineX)},${f1(t.y)}C${f1(mx)},${f1(t.y)} ${f1(mx)},${f1(yc)} ${f1(cardX)},${f1(yc)}`;
          conn += `<path class="gx-trunk${hc(t.gk)}" data-g="${t.gk}" d="${d}" stroke-width="${f1(t.w)}"/>`;
        }
      } else if (trunks.length) {
        // The river: each group joins the bus, and the bus flows into the
        // card at the card's middle. A bus segment carries the groups beyond it.
        const ys = [...new Set([...trunks.map((t) => t.y), fy])].sort((a, b) => a - b);
        for (let i = 0; i + 1 < ys.length; i++) {
          const a = ys[i], b = ys[i + 1];
          const carried = trunks.filter((t) => (b <= fy ? t.y <= a : t.y >= b)).reduce((x, t) => x + t.n, 0);
          if (carried) conn += `<path class="gx-bus" d="M${f1(busX)},${f1(a)}V${f1(b)}" stroke-width="${f1(wOf(carried))}"/>`;
        }
        conn += `<path class="gx-bus" d="M${f1(busX)},${f1(fy)}H${f1(cardX)}" stroke-width="${f1(wOf(sd.n))}"/>`;
        for (const t of trunks) {
          conn += `<path class="gx-trunk${hc(t.gk)}" data-g="${t.gk}" d="M${f1(spineX)},${f1(t.y)}H${f1(busX)}" stroke-width="${f1(t.w)}"/>`;
          route += `<path class="gx-route${hc(t.gk)}" data-g="${t.gk}" d="M${f1(spineX)},${f1(t.y)}H${f1(busX)}V${f1(fy)}H${f1(cardX)}"/>`;
        }
      }
      const btn = (x, yy, label, title, anc = anchor) =>
        `<g class="gx-morebtn" data-more="${side}" role="button" tabindex="0" aria-label="${esc(title)}"><title>${esc(title)}</title><text class="gx-more" x="${f1(x)}" y="${f1(yy)}" text-anchor="${anc}">${esc(clipToWidth(label, room, 11))}</text></g>`;
      if (sd.rest) {
        y += rowH * 0.4;
        s += btn(colEdge + dir * 6, y, `Show all ${sd.n.toLocaleString()} ${sideDir < 0 ? "upstream" : "downstream"} arrows`, "Show every arrow on this side");
        if (sd.restSingle) {
          const tail = `${sd.restSingle.toLocaleString()} of the ${sd.rest.toLocaleString()} not shown have 1 paper.`;
          s += `<text class="gx-more gx-sub" x="${f1(colEdge + dir * 6)}" y="${f1(y + 16)}" text-anchor="${anchor}">${esc(clipToWidth(tail, room, 11))}</text>`;
        }
        y += rowH * (sd.restSingle ? 1 : 0);
      } else if (expanded[side] && sd.n) {
        y += rowH * 0.4;
        s += btn(colEdge + dir * 6, y, "Show fewer", "Show only the strongest arrows on this side");
      }
      if (!sd.n) {
        const note = sideDir > 0 && data.module ? "A gene module has no arrows out." : sideDir < 0
          ? `Nothing in this graph acts on ${L.main}.`
          : `${L.main} acts on nothing in this graph.`;
        const ny = narrow ? y : fy;
        s += `<text class="gx-empty" x="${f1(headX)}" y="${f1(ny)}" text-anchor="${anchor}">${esc(clipToWidth(note, room, 12))}</text>`;
        y = ny;
        if (sideDir > 0 && data.module) { s += moduleNote(data.module, headX, ny + 24, room); y = ny + 58; }
      }
      // Side titles, and a note on what the row numbers count.
      const hroom = narrow ? W - 32 : room;
      const head = sideDir < 0 ? "UPSTREAM · ARROWS IN" : "DOWNSTREAM · ARROWS OUT";
      s += `<text class="gx-side" x="${f1(headX)}" y="${f1(headY)}" text-anchor="${anchor}">${esc(clipToWidth(head, hroom * 0.82, 10.5, 500))}</text>`;
      const papers = sideDir < 0 ? data.upPapers : data.downPapers;
      const sub = `${sd.n.toLocaleString()} arrow${sd.n === 1 ? "" : "s"} from ${papers.toLocaleString()} paper${papers === 1 ? "" : "s"}`;
      s += `<text class="gx-sidesub" x="${f1(headX)}" y="${f1(headY + 16)}" text-anchor="${anchor}">${esc(clipToWidth(sub, hroom, 11))}</text>`;
      if (sd.n) {
        const unit = "Number: papers per arrow";
        const uw = Math.min(textWidth(unit, 11), hroom);
        s += `<text class="gx-sidesub gx-unit" x="${f1(headX)}" y="${f1(headY + 32)}" text-anchor="${anchor}">${esc(clipToWidth(unit, hroom, 11))}</text>`;
        // The top "Show fewer" sits on the same line, so a long side can be
        // closed without a scroll to its end.
        if (expanded[side] && !sd.rest && hroom - uw > 90) s += btn(headX + dir * (uw + 14), headY + 32, "Show fewer", "Show only the strongest arrows on this side");
      }
      cursor = y + 36;
    }
    if (narrow) H = Math.max(Hview, cursor);
    const card = `<g class="gx-card"><rect x="${f1(cx - cardW / 2)}" y="${f1(fy - cardH / 2)}" width="${f1(cardW)}" height="${cardH}" rx="10"/>` +
      `<text class="gx-cardname" x="${cx}" y="${f1(fy - 8)}" text-anchor="middle" font-size="${cardFs}"><title>${esc(L.full)}</title>${esc(cardMain)}</text>` +
      `<text class="gx-cardsub" x="${cx}" y="${f1(fy + 12)}" text-anchor="middle">${esc(clipToWidth(data.typeName + (L.sub ? ` · ${L.sub}` : ""), cardW - 12, 11))}</text>` +
      `<text class="gx-cardsub2" x="${cx}" y="${f1(fy + 30)}" text-anchor="middle">${esc(clipToWidth(stats, cardW - 8, 11))}</text></g>`;
    el.innerHTML = `<svg class="gx-svg gx-fan" width="${W}" height="${Math.ceil(H)}" viewBox="0 0 ${W} ${Math.ceil(H)}" role="img" aria-label="Evidence around ${esc(L.main)}">` +
      `<g class="gx-conns">${conn}</g><g class="gx-routes">${route}</g>${s}${card}</svg>`;
    return performance.now() - t0;
  }

  function moduleNote(mod, x, y, room) {
    const lines = [
      `${mod.label || mod.collection || "Gene"} gene set, ${(mod.size || 0).toLocaleString()} genes`,
      `${(mod.inCorpus || 0).toLocaleString()} of its genes are in this graph.`,
    ];
    let out = lines.map((t, i) => `<text class="gx-sidesub" x="${x}" y="${y + i * 17}">${esc(clipToWidth(t, room, 11))}</text>`).join("");
    if (mod.url) out += `<a href="${esc(mod.url)}" target="_blank" rel="noopener"><text class="gx-link-text" x="${x}" y="${y + 2 * 17}">${esc(clipToWidth(`${mod.id || "Gene set"} ↗`, room, 11))}</text></a>`;
    return out;
  }

  const ms = draw();
  const pick = (ev) => {
    const more = ev.target.closest && ev.target.closest("[data-more]");
    if (more) { if (opts.onMore) opts.onMore(more.getAttribute("data-more")); return true; }
    const ent = ev.target.closest && ev.target.closest("[data-focus]");
    if (ent) { opts.onFocus(ent.getAttribute("data-focus")); return true; }
    const arr = ev.target.closest && ev.target.closest("[data-a]");
    if (arr) {
      const [s, r, o] = arr.getAttribute("data-a").split("\t");
      opts.onArrow({ s, r, o });
      return true;
    }
    return false;
  };
  el.onclick = (ev) => pick(ev);
  // Hover: the row's stub and the route of its group light up, and the
  // other connectors dim.
  let hoverK = "";
  const setHover = (k, g) => {
    if (k === hoverK) return;
    hoverK = k;
    const svg = el.querySelector("svg");
    if (!svg) return;
    svg.classList.toggle("gx-hovering", !!k);
    for (const c of svg.querySelectorAll(".gx-conns .on, .gx-routes .on")) c.classList.remove("on");
    if (!k) return;
    for (const c of svg.querySelectorAll(".gx-stub")) if (c.getAttribute("data-k") === k) c.classList.add("on");
    for (const c of svg.querySelectorAll(`.gx-conns [data-g="${g}"], .gx-routes [data-g="${g}"]`)) c.classList.add("on");
  };
  const rowOf = (ev) => {
    const r = ev.target.closest && ev.target.closest(".gx-row");
    return r ? [r.getAttribute("data-k"), r.getAttribute("data-g")] : ["", ""];
  };
  el.onmouseover = (ev) => setHover(...rowOf(ev));
  el.onmouseleave = () => setHover("", "");
  el.onfocusin = (ev) => setHover(...rowOf(ev));
  el.onkeydown = (ev) => {
    if ((ev.key === "Enter" || ev.key === " ") && pick(ev)) ev.preventDefault();
  };
  const ro = typeof ResizeObserver === "function"
    ? new ResizeObserver(() => {
        if (!el.isConnected) { ro.disconnect(); return; }
        if (el.clientWidth !== lastW) { draw(); hoverK = ""; }
      })
    : null;
  if (ro) ro.observe(el);
  return { ms, redraw: draw, destroy() { if (ro) ro.disconnect(); el.onclick = null; el.onkeydown = null; el.onmouseover = null; el.onmouseleave = null; el.onfocusin = null; } };
}
