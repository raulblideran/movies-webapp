// Service worker: makes the site installable, and keeps a copy of it all on the device for when there's no signal
// (or hardly any). Served by the /sw.js endpoint in Program.cs, which fills in the placeholders below, so every
// deploy produces a new worker.
//
// The installed app asks for the whole copy (js/pwa.js posts "save"); an ordinary browser tab only keeps what it
// has opened. Four caches:
//   movies-<stamp>    pages, scripts, styles, pictures of the design: replaced by each deploy
//   offline-data      the collection, releases and CeX data, and when they were saved
//   offline-images    posters and disc covers
//   offline-fonts     Google Fonts and the QR-code library
const VERSION = "{{stamp}}";
const DEV = "{{environment}}" === "Development";
const SHELL_FILES = "{{shell}}"; // the list itself, once served
const CACHE = `movies-${VERSION}`;
const DATA = "offline-data";
const IMAGES = "offline-images";
const FONTS = "offline-fonts";
const OFFLINE_URL = "/offline.html";
const STATE = "/offline-state"; // in offline-data: { at, version, complete }, read by js/pwa.js

// Pages that work offline. Editor pages need the network anyway.
const PAGES = ["/", "/watchlist", "/releases", "/stats", "/cex", "/watches"];
const pageOf = (path) => (path === "/index.html" ? "/" : path.replace(/\.html$/, ""));
const EXTRAS = [OFFLINE_URL, "/manifest.webmanifest", "/favicon.svg", "/favicon-32.png", "/apple-touch-icon.png"];
// Read-only, anonymous data. Everything else under /api/ (sign-in, account, users, export, edits, distances from
// home) always goes straight to the network and is never kept.
const API = ["/api/titles", "/api/releases", "/api/titles/people", "/api/goals", "/api/coming-soon", "/api/cex-items", "/api/cex/stores", "/api/cex/stock", "/api/cex/history"];
const REQUIRED = new Set(["/api/titles", "/api/releases"]); // without these there's no copy
const CDN_HOSTS = new Set(["fonts.googleapis.com", "fonts.gstatic.com", "cdnjs.cloudflare.com"]);
const TMDB = "https://image.tmdb.org";
const POSTER = 342; // the one poster size saved: smaller ones are drawn from it, bigger ones when offline

const WAIT_MS = 4000; // a weak signal: how long before the saved copy is shown instead
const WEAK_WAIT_MS = 1000; // the same, once it has just been that slow
const LATE_MS = 15000; // how much longer the real answer has to arrive for next time, so requests don't pile up
const AFTER_EDIT_MS = 60000; // after an edit, wait for the real answer, so the change never looks lost

const MATCH = { ignoreVary: true };
let weakUntil = 0;
let editedAt = 0;

self.addEventListener("install", (event) => {
    event.waitUntil(
        (async () => {
            const cache = await caches.open(CACHE);
            await cache.addAll([OFFLINE_URL, "/icons/icon-192.png", "/favicon.svg"]);
            // With a copy on this device, the new version is downloaded whole before it takes over: if the
            // connection drops, the old one stays, still working.
            const state = await readState();
            if (state) {
                await saveShell();
                await writeState({ ...state, version: VERSION });
            }
            await self.skipWaiting();
        })(),
    );
});

self.addEventListener("activate", (event) => {
    event.waitUntil(
        caches
            .keys()
            .then((keys) => Promise.all(keys.filter((k) => k.startsWith("movies-") && k !== CACHE).map((k) => caches.delete(k))))
            .then(() => self.clients.claim()),
    );
});

// ---------- answering the pages ----------

self.addEventListener("fetch", (event) => {
    const req = event.request;
    const url = new URL(req.url);
    const own = url.origin === location.origin;
    if (req.method !== "GET") {
        if (own && url.pathname.startsWith("/api/") && !url.pathname.startsWith("/api/auth/")) editedAt = Date.now();
        return;
    }

    if (req.mode === "navigate") {
        if (!own) return;
        const page = pageOf(url.pathname);
        if (PAGES.includes(page)) event.respondWith(networkFirst(event, CACHE, page, { keep: isThisVersion, fallback: OFFLINE_URL }));
        else if (!url.pathname.startsWith("/api/")) event.respondWith(fetch(req).catch(() => caches.match(OFFLINE_URL)));
        return;
    }

    if (!own) {
        if (CDN_HOSTS.has(url.hostname)) event.respondWith(font(req));
        else if (req.destination === "image" || url.origin === TMDB) event.respondWith(picture(event, url));
        return;
    }

    if (url.pathname.startsWith("/api/")) {
        const path = url.pathname.replace(/\/$/, "");
        if (/^\/api\/releases\/\d+\/(photo|cover)$/.test(path)) event.respondWith(picture(event, url));
        else if (API.includes(path) && !url.search) event.respondWith(networkFirst(event, DATA, path));
        else {
            const derive = derived(path, url.searchParams);
            if (derive) event.respondWith(networkOr(event, derive));
        }
        return;
    }
    // In development `dotnet watch` hot-reloads files without changing their ?v= stamp,
    // so never serve them from the cache there.
    if (DEV) event.respondWith(networkFirst(event, CACHE, req));
    else if (url.searchParams.has("v")) event.respondWith(versioned(req)); // versioned scripts/styles never change
    else event.respondWith(staleWhileRevalidate(req));
});

const isThisVersion = async (res) => (await res.text()).includes(VERSION);

// The network's answer, or the saved one when there's no connection, the server is down, or it's taking too long.
//   saved()     the saved answer, or undefined
//   arrived(p)  p: the network's answer, on its way
async function networkOr(event, saved, arrived = () => {}) {
    const stop = new AbortController();
    const network = fetch(event.request, { signal: stop.signal });
    arrived(network);
    event.waitUntil(network.catch(() => {}));
    const wait = Date.now() - editedAt < AFTER_EDIT_MS ? null : Date.now() < weakUntil ? WEAK_WAIT_MS : WAIT_MS;
    let res = null, error = null;
    try {
        res = await (wait === null ? network : Promise.race([network, new Promise((r) => setTimeout(r, wait, null))]));
        if (!res) weakUntil = Date.now() + 30000;
    } catch (e) {
        error = e;
    }
    if (res && res.status < 500) return res;
    const copy = await saved().catch(() => undefined);
    if (copy) {
        if (!res && !error) setTimeout(() => stop.abort(), LATE_MS);
        return copy;
    }
    if (error) throw error;
    return res ?? network; // nothing saved: it's worth waiting for
}

// The same, keeping the network's answer for next time, even one that comes too late.
//   keep(res)   false: don't keep this one
async function networkFirst(event, cacheName, key, { keep = async () => true, fallback } = {}) {
    let done;
    event.waitUntil(new Promise((r) => (done = r)));
    const store = (network) =>
        network
            .then(async (res) => {
                if (!res.ok) return;
                const copy = res.clone(); // before the page starts reading it
                if (await keep(copy.clone())) await (await caches.open(cacheName)).put(key, copy);
            })
            .catch(() => {})
            .finally(done);
    try {
        return await networkOr(event, async () => (await caches.open(cacheName)).match(key, MATCH), store);
    } catch (e) {
        const page = fallback && (await caches.match(fallback));
        if (page) return page;
        throw e;
    }
}

async function versioned(req) {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(req, MATCH);
    if (cached) return cached;
    try {
        const res = await fetch(req);
        if (res.ok) cache.put(req, res.clone()).catch(() => {});
        return res;
    } catch (e) {
        // the page is from another deploy than this copy: its own version of the file is better than none
        const other = await cache.match(req, { ...MATCH, ignoreSearch: true });
        if (other) return other;
        throw e;
    }
}

async function staleWhileRevalidate(req) {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(req, MATCH);
    const network = fetch(req).then((res) => {
        if (res.ok) cache.put(req, res.clone()).catch(() => {});
        return res;
    });
    if (!cached) return network;
    network.catch(() => {});
    return cached;
}

// Asked for with CORS: an answer the browser hides from us counts for megabytes against the site's storage.
const cors = (url, init) => fetch(url, { mode: "cors", credentials: "omit", ...init });

async function font(req) {
    const cache = await caches.open(FONTS);
    const cached = await cache.match(req.url, MATCH);
    if (cached) return cached;
    const res = await cors(req.url).catch(() => fetch(req));
    if (res.ok) cache.put(req.url, res.clone()).catch(() => {});
    return res;
}

// A poster by the size it's saved in; anything else by its own address.
function savedPicture(url) {
    const [, size, path] = (url.origin === TMDB && url.pathname.match(/^\/t\/p\/w(\d+)(\/.+)$/)) || [];
    return path ? { key: `${TMDB}/t/p/w${POSTER}${path}`, bigger: Number(size) > POSTER } : { key: url.href, bigger: false };
}

async function picture(event, url) {
    const { key, bigger } = savedPicture(url);
    const cached = await (await caches.open(IMAGES)).match(key, MATCH);
    if (!cached) {
        // not left hanging (see LATE_MS): the page draws the cover instead
        const stop = new AbortController();
        const timer = setTimeout(() => stop.abort(), WAIT_MS + LATE_MS);
        return fetch(event.request, { signal: stop.signal }).finally(() => clearTimeout(timer));
    }
    // a bigger picture than the saved one, or one saved unseen (it could be an error): only when the real one can't be had
    return bigger || cached.type === "opaque" ? networkOr(event, async () => cached) : cached;
}

// ---------- answers worked out from what's saved ----------

async function savedJson(path) {
    const res = await (await caches.open(DATA)).match(path, MATCH);
    return res && res.json();
}

const json = (value, headers = {}) => new Response(JSON.stringify(value), { headers: { "Content-Type": "application/json; charset=utf-8", ...headers } });
const notFound = () => new Response("{}", { status: 404, headers: { "Content-Type": "application/json" } });

// What answers this address from the saved data, or null when nothing can.
function derived(path, params) {
    let m;
    if ((m = path.match(/^\/api\/releases\/(\d+)$/)))
        return async () => {
            const all = await savedJson("/api/releases");
            const one = all?.find((r) => r.id === Number(m[1]));
            return all && (one ? json(one) : notFound());
        };
    if (path === "/api/cex/history" && params.get("sku"))
        return async () => {
            const all = await savedJson("/api/cex/history");
            return all && json(all.filter((h) => h.sku === params.get("sku")));
        };
    if ((m = path.match(/^\/api\/cex\/([^/]+)\/stores$/))) return () => stockNear(decodeURIComponent(m[1]), Number(params.get("lat")), Number(params.get("lon")));
    if ((m = path.match(/^\/api\/cex\/([^/]+)$/)) && m[1] !== "status") return () => lastPrice(decodeURIComponent(m[1]));
    return null;
}

// GET /api/cex/{sku}: the last recorded prices
async function lastPrice(sku) {
    const all = await savedJson("/api/cex/history");
    if (!all) return undefined;
    const h = all.find((x) => x.sku === sku);
    const last = h?.points.at(-1);
    if (!last) return notFound();
    return json({ sku, boxName: h.boxName ?? sku, sellPrice: last.sell, cashPrice: last.cash, exchangePrice: last.exchange, category: h.category, asOf: last.date });
}

// GET /api/cex/{sku}/stores?lat=&lon=: every store that had it, nearest first (as CexImportService.StockNearAsync)
async function stockNear(sku, lat, lon) {
    const [stock, stores] = await Promise.all([savedJson("/api/cex/stock"), savedJson("/api/cex/stores")]);
    const item = stock?.find((s) => s.sku === sku);
    if (!item || !stores) return undefined;
    const byId = new Map(stores.map((s) => [s.storeId, s]));
    const near = item.stores
        .filter((s) => byId.has(s.storeId))
        .map((s) => ({ ...s, distanceMiles: Math.round(miles(lat, lon, byId.get(s.storeId)) * 100) / 100 }))
        .sort((a, b) => a.distanceMiles - b.distanceMiles);
    return json(near, { "X-Cex-As-Of": item.asOf });
}

function miles(lat, lon, store) {
    const rad = Math.PI / 180;
    const a =
        Math.sin(((store.latitude - lat) * rad) / 2) ** 2 +
        Math.cos(lat * rad) * Math.cos(store.latitude * rad) * Math.sin(((store.longitude - lon) * rad) / 2) ** 2;
    return 3958.8 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// ---------- saving it all ----------

let saving = null;
self.addEventListener("message", (event) => {
    if (event.data?.type !== "save") return;
    saving ??= save()
        .catch((e) => {
            console.warn("Couldn't finish the offline copy", e);
            return tell({ failed: true });
        })
        .finally(() => (saving = null));
    event.waitUntil(saving);
});

async function tell(message) {
    for (const client of await self.clients.matchAll({ includeUncontrolled: true })) client.postMessage({ type: "offline", ...message });
}

async function readState() {
    return savedJson(STATE);
}
async function writeState(state) {
    await (await caches.open(DATA)).put(STATE, json(state));
}

// The data first (it's small, and what matters most in a shop), then the pages, then the pictures. Whatever is
// already here isn't fetched again, so one that was cut off carries on from there.
async function save() {
    await tell({ done: 0, total: 0 });
    const data = await saveData();
    const at = new Date().toISOString();
    const before = await readState();
    await writeState({ at, version: before?.version ?? null, complete: false });
    await tell({ done: 0, total: 0 });
    await saveShell();
    await writeState({ at, version: VERSION, complete: false });
    const missing = await savePictures(data);
    await writeState({ at, version: VERSION, complete: true, missing });
    await tell({ finished: true });
}

async function fetchOk(url, init = {}) {
    const res = await fetch(url, { signal: AbortSignal.timeout(60000), ...init });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return res;
}

async function saveData() {
    const answers = await Promise.all(
        API.map(async (path) => {
            try {
                const res = await fetchOk(path, { cache: "no-store" });
                return [path, new Response(await res.blob(), { headers: res.headers })]; // all of it, before any is kept
            } catch (e) {
                if (REQUIRED.has(path)) throw e;
                return [path, null]; // the last one saved stays
            }
        }),
    );
    const cache = await caches.open(DATA);
    for (const [path, res] of answers) if (res) await cache.put(path, res);
    const [titles, releases, items, soon] = await Promise.all(["/api/titles", "/api/releases", "/api/cex-items", "/api/coming-soon"].map(savedJson));
    return { titles, releases, items: items ?? [], soon: soon ?? [] };
}

async function saveShell() {
    const cache = await caches.open(CACHE);
    const have = new Set((await cache.keys()).map((r) => r.url));
    const urls = [...PAGES, ...EXTRAS, ...SHELL_FILES].filter((u) => !have.has(new URL(u, location.origin).href));
    await pool(urls, 6, async (url) => {
        const res = await fetchOk(url);
        if (PAGES.includes(url) && !(await isThisVersion(res.clone()))) throw new Error(`${url} is from another version`);
        await cache.put(url, res);
    });
    await saveFonts(cache).catch((e) => console.warn("Not every font was saved", e)); // the system's stand in
}

// The fonts the pages and themes ask for: Google's stylesheets, and the Latin files in them
async function saveFonts(shell) {
    const sheets = new Set();
    for (const url of ["/", ...SHELL_FILES.filter((f) => f.startsWith("/css/"))]) {
        const text = (await (await shell.match(url, MATCH))?.text()) ?? "";
        for (const [u] of text.matchAll(/https:\/\/(?:fonts\.googleapis\.com\/css2|cdnjs\.cloudflare\.com\/)[^"')\s]+/g)) sheets.add(u.replaceAll("&amp;", "&"));
    }
    const cache = await caches.open(FONTS);
    const keep = async (url) => {
        const cached = await cache.match(url, MATCH);
        if (cached) return cached;
        const res = await cors(url, { signal: AbortSignal.timeout(60000) });
        if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
        await cache.put(url, res.clone());
        return res;
    };
    const files = new Set();
    await pool([...sheets], 4, async (url) => {
        const css = await (await keep(url)).text();
        for (const [, file] of css.matchAll(/\/\* latin(?:-ext)? \*\/[^}]*?url\((https:[^)]+)\)/g)) files.add(file);
    });
    await pool([...files], 6, keep);
}

// Every cover, and none that nothing uses any more. Returns how many couldn't be had.
async function savePictures({ titles, releases, items, soon }) {
    const wanted = new Set();
    const add = (address) => address && wanted.add(savedPicture(new URL(address, location.origin)).key);
    for (const t of titles) add(t.posterPath ? `${TMDB}/t/p/w${POSTER}${t.posterPath}` : t.posterUrl);
    for (const s of soon) add(s.posterUrl);
    for (const r of releases) add(r.coverUrl ?? r.photoUrl);
    for (const i of items) add(i.imageUrl);

    const cache = await caches.open(IMAGES);
    const have = new Set((await cache.keys()).map((r) => r.url));
    for (const url of have) if (!wanted.has(url)) await cache.delete(url);
    const todo = [...wanted].filter((u) => !have.has(u));
    const total = todo.length;
    let done = 0, missing = 0;
    await pool(todo, 6, async (url) => {
        const signal = AbortSignal.timeout(60000);
        const readable = url.startsWith(location.origin) || url.startsWith(TMDB);
        try {
            // other sites' (CeX's pictures of what's tracked) don't allow CORS: kept unseen
            const res = await (readable ? cors(url, { signal }) : fetch(url, { mode: "no-cors", credentials: "omit", signal }));
            if (res.ok || res.type === "opaque") await cache.put(url, res);
            else missing++; // gone from there: the page has something to draw instead
        } catch (e) {
            if (readable) throw e; // the connection: carry on next time
            missing++;
        }
        done++;
        if (done % 5 === 0 || done === total) await tell({ done, total });
    });
    return missing;
}

// fn on each, a few at a time. Stops at the first that fails.
async function pool(list, size, fn) {
    const queue = [...list];
    let failed = false;
    await Promise.all(
        Array.from({ length: size }, async () => {
            while (queue.length && !failed) {
                try {
                    await fn(queue.shift());
                } catch (e) {
                    failed = true;
                    throw e;
                }
            }
        }),
    );
}
