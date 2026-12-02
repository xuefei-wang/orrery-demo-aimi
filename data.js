// Fetch + cache the static JSON bundle. The frontend reads ONLY these files.
// Data is keyed by domain (dashboard/data/<domain>/*.json); setDomain()
// selects which one load() reads from and clears the cache on change.
//
// Data URLs are resolved against THIS module's URL (import.meta.url), not the
// document — so the same engine works whether it is loaded by the landing page
// (dashboard/index.html) or a per-domain page (dashboard/<domain>/index.html),
// which sits one directory deeper.
const dataURL = (rel) => new URL(`data/${rel}`, import.meta.url);
const cache = new Map();

// The Vercel build (vercel.json buildCommand) gzips every file under data/ in
// place, skipping already compressed files. Data files of 1 MB or more also
// use gzip in a local checkout. Inflate only a body with the gzip magic number, so
// both work, also when a server already decoded a Content-Encoding: gzip.
export async function readJSON(r) {
  const bytes = new Uint8Array(await r.arrayBuffer());
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) {
    return JSON.parse(new TextDecoder().decode(bytes));
  }
  const inflated = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(inflated).json();
}
let domain = null;

export function setDomain(name) {
  if (name === domain) return;
  domain = name;
  cache.clear();
}

export const getDomain = () => domain;

// Read dashboard/data/<from>/<name>.json, cached by that path. load() reads
// from the page's own domain; the All-domains page reads the files of each
// domain (search.json) with loadFrom().
export async function loadFrom(from, name) {
  const key = `${from}/${name}`;
  if (!cache.has(key)) {
    const p = fetch(dataURL(`${from}/${name}.json`)).then((r) => {
      if (!r.ok) throw new Error(`failed to load ${from}/${name}.json (${r.status})`);
      return readJSON(r);
    });
    // Do not keep a failure: a later call (the "Try again" button) fetches again.
    p.catch(() => {
      if (cache.get(key) === p) cache.delete(key);
    });
    cache.set(key, p);
  }
  return cache.get(key);
}

export async function load(name) {
  return loadFrom(domain, name);
}

// The landing page and each domain page read this once: [{"name","title"}, ...].
export async function loadDomains() {
  const r = await fetch(dataURL("domains.json"));
  if (!r.ok) throw new Error(`failed to load domains.json (${r.status})`);
  return readJSON(r);
}

export const fmt = (n) =>
  typeof n === "number" ? n.toLocaleString("en-US") : n ?? "—";

// Stable color per node/entity type — used by graph, legend, overview.
// Domain-general: the type set is not known ahead of time, so a type's color
// is derived by hashing its name into a fixed palette. Same type → same color
// across every view and every domain, with no per-domain configuration.
const UNTYPED_COLOR = "#525a68";
export const TYPE_PALETTE = [
  "#5b8cff", "#37d9a0", "#f5a623", "#c17bff", "#ff7ab6", "#4bd0e6",
  "#e2c541", "#ff8a5b", "#7fd15b", "#e05b7a", "#b08968", "#2a78d6",
  "#0ca30c", "#a05cc8", "#26a69a", "#8d6e63",
];
const hashStr = (s) => {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
};
export const typeColor = (t) =>
  !t || t === "untyped"
    ? UNTYPED_COLOR
    : TYPE_PALETTE[hashStr(t) % TYPE_PALETTE.length];

// The color of the i-th type past the palette: golden-angle hue steps with
// two lightness levels, so each extra type gets its own color.
const extraColor = (i) =>
  `hsl(${Math.round((i * 137.508 + 20) % 360)}, 62%, ${i % 2 ? 48 : 64}%)`;

// Human label of a type, relation or layer name ("data_kind" -> "data kind").
export const humanize = (t) => (t || "untyped").replace(/_/g, " ");

// Distinct color function for a KNOWN set of types: assigns palette colors by
// sorted position, then generated colors past the palette (16), so no two types
// of the set share a color. Order-independent — every view that passes the
// same type set gets the same colors.
export function makeTypeColor(types) {
  const sorted = [...new Set(types)]
    .filter((t) => t && t !== "untyped")
    .sort();
  const map = new Map();
  sorted.forEach((t, i) => {
    map.set(
      t,
      i < TYPE_PALETTE.length ? TYPE_PALETTE[i] : extraColor(i - TYPE_PALETTE.length),
    );
  });
  return (t) =>
    !t || t === "untyped" ? UNTYPED_COLOR : map.get(t) || typeColor(t);
}
