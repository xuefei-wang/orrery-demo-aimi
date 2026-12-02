import { loadFrom, readJSON } from "../data.js";

// The claims of one domain, held by a worker. JSON.parse of the 70 MB
// claims.json of a big domain took ~1.4 s on the main thread, and the idle
// prefetch froze every hover in that window. The worker fetches and parses
// the file itself (with data.js readJSON, so a gzipped file works too), keeps
// the map, and answers get(ids) with just those claims. One store at a time:
// a visit to another domain ends the old worker. Without workers (or if one
// fails to start) the store falls back to loading claims.json on the main thread.
//
// The worker also reports download progress, so a view can draw a progress
// line: store.progress is 0..1 while the file downloads, null while the
// amount left is not known (no size header, or parsing), 1 once it is read; store.onProgress(fn) calls fn(progress, done)
// on each change and returns a function that removes fn.
let store = null;

export function claimStore(domain) {
  if (store && store.domain === domain) return store;
  if (store && store.worker) store.worker.terminate();
  const url = new URL(`../data/${domain}/claims.json`, import.meta.url).href;
  const listeners = new Set();
  let progress = 0;
  let done = false;
  const report = (p, fin = false) => {
    progress = p;
    if (fin) done = true;
    for (const fn of listeners) {
      try { fn(progress, done); } catch { /* a listener error must not stop the others */ }
    }
  };
  let worker = null;
  try {
    const src = `${readJSON.toString()}
      const ready = (async () => {
        const r = await fetch(${JSON.stringify(url)});
        if (!r.ok) throw new Error("claims.json: HTTP " + r.status);
        let body = r;
        if (r.body && r.body.getReader) {
          // Behind Content-Encoding the header holds the compressed size: clamp to 1.
          const total = +r.headers.get("content-length") || 0;
          const reader = r.body.getReader();
          const parts = [];
          let got = 0, last = 0;
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            parts.push(value);
            got += value.length;
            if (got - last > 262144) { last = got; postMessage({ progress: total ? Math.min(1, got / total) : null }); }
          }
          // Parsing has no progress of its own: null = busy, amount not known.
          postMessage({ progress: null });
          body = new Response(new Blob(parts));
        }
        const cs = await readJSON(body);
        return new Map(cs.map((c) => [c.id, c]));
      })();
      ready.then(() => postMessage({ ready: true }), (err) => postMessage({ failed: String(err) }));
      onmessage = (ev) => ready.then(
        (m) => postMessage({ n: ev.data.n, claims: ev.data.ids.map((id) => m.get(id) || null) }),
        (err) => postMessage({ n: ev.data.n, error: String(err) }),
      );`;
    const blobUrl = URL.createObjectURL(new Blob([src], { type: "text/javascript" }));
    worker = new Worker(blobUrl);
    URL.revokeObjectURL(blobUrl);
  } catch {
    worker = null;
  }
  const calls = new Map();
  let n = 0;
  let fallback = null;
  const viaMain = (ids) => {
    if (!fallback) {
      fallback = loadFrom(domain, "claims").then((cs) => new Map(cs.map((c) => [c.id, c])));
      fallback.then(() => report(1, true), () => report(1, true));
    }
    return fallback.then((m) => ids.map((id) => m.get(id) || null));
  };
  if (worker) {
    worker.onmessage = (ev) => {
      const d = ev.data;
      if (d.n === undefined) {
        if (d.ready || d.failed) report(1, true);
        else if ("progress" in d) report(d.progress);
        return;
      }
      const call = calls.get(d.n);
      if (!call) return;
      calls.delete(d.n);
      // A failed worker fetch (e.g. a 401 behind basic auth) retries on the main thread.
      if (d.error) viaMain(call.ids).then(call.resolve, call.reject);
      else call.resolve(d.claims);
    };
    // A worker that cannot start (a blocked blob: URL) fails every call over to the main thread.
    worker.onerror = (ev) => {
      ev.preventDefault();
      worker = null;
      for (const [, call] of calls) viaMain(call.ids).then(call.resolve, call.reject);
      calls.clear();
    };
  }
  store = {
    domain,
    get worker() { return worker; },
    get progress() { return progress; },
    get done() { return done; },
    onProgress(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    get(ids) {
      if (!worker) return viaMain(ids);
      return new Promise((resolve, reject) => {
        const k = ++n;
        calls.set(k, { resolve, reject, ids });
        worker.postMessage({ n: k, ids });
      });
    },
  };
  return store;
}
