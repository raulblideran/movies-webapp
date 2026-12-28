// Registers the service worker (sw.js), which makes the site installable as an app, and has the installed app keep
// a copy of the whole collection on the device: when it's opened (at most once an hour) and with "Update now".
// The copy itself is made in sw.js.
//
// Offline.line()     the "Saved for offline…" line, for the account menu (js/auth.js); "" outside the app
// Offline.saved()    "today 14:02", or "" when nothing is saved
// Offline.update()   save it again now
// Offline.changed()  something was edited: the copy is out of date
// "offline-changed" on document: the line has changed.

(function () {
    const SAVE_EVERY_MS = 60 * 60 * 1000;
    const STALLED_MS = 75 * 1000; // longer than the worker waits for one file
    const CHANGED_KEY = "offlineChanged";
    const installed = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
    const supported = "serviceWorker" in navigator && "caches" in window;

    let state = null; // { at, version, complete, missing }: what sw.js last saved
    let progress = null; // { done, total } while it's saving
    let failed = false;
    let stalled = null, retries = 0;

    const announce = () => document.dispatchEvent(new CustomEvent("offline-changed"));

    async function readState() {
        try {
            state = (await (await caches.match("/offline-state"))?.json()) ?? null;
        } catch {
            state = null; // storage unavailable
        }
    }

    // "today 14:02", "26 Dec, 14:02"
    function saved() {
        if (!state) return "";
        const at = new Date(state.at);
        const time = at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
        return at.toDateString() === new Date().toDateString() ? `today ${time}` : `${at.toLocaleDateString("en-GB", { day: "numeric", month: "short" })}, ${time}`;
    }

    function line() {
        if (!installed || !supported) return "";
        const button = (label) => `<button type="button" class="link" data-offline-update>${label}</button>`;
        if (progress) return `Saving for offline… ${progress.total ? `${progress.done} of ${progress.total} covers` : ""}`;
        if (failed) return `${state ? `Saved for offline ${saved()}, but the last update didn't finish.` : "Couldn't save for offline."} ${button("Try again")}`;
        if (!state) return `Not saved for offline yet. ${button("Save now")}`;
        return `Saved for offline ${saved()}${state.complete ? "" : ", some covers missing"}. ${button("Update now")}`;
    }

    // The phone may stop the worker partway: no news for a while means asking again, and it carries on from there.
    function watch() {
        clearTimeout(stalled);
        if (!progress) return;
        stalled = setTimeout(() => {
            if (retries++ < 3) return ask();
            progress = null;
            failed = true;
            announce();
        }, STALLED_MS);
    }

    async function ask() {
        progress ??= { done: 0, total: 0 };
        failed = false;
        announce();
        watch();
        (await navigator.serviceWorker.ready).active.postMessage({ type: "save" });
    }

    function update() {
        if (progress) return;
        retries = 0;
        try {
            localStorage.removeItem(CHANGED_KEY);
        } catch {}
        ask();
    }

    function changed() {
        if (!installed) return;
        try {
            localStorage.setItem(CHANGED_KEY, "1"); // the next page saves it again
        } catch {}
    }

    function due() {
        if (!state?.complete || state.version !== document.documentElement.dataset.assetVersion) return true;
        let edited = false;
        try {
            edited = !!localStorage.getItem(CHANGED_KEY);
        } catch {}
        return edited || Date.now() - new Date(state.at) > SAVE_EVERY_MS;
    }

    window.Offline = { line, saved, update, changed };
    if (!supported) return;

    navigator.serviceWorker.addEventListener("message", async (e) => {
        if (e.data?.type !== "offline") return;
        if (e.data.finished || e.data.failed) {
            progress = null;
            failed = !!e.data.failed;
            await readState();
        } else {
            progress = { done: e.data.done, total: e.data.total };
            failed = false;
        }
        watch();
        announce();
    });
    document.addEventListener("click", (e) => e.target.closest?.("[data-offline-update]") && update());

    readState().then(announce);
    window.addEventListener("load", async function () {
        try {
            await navigator.serviceWorker.register("/sw.js", { scope: "/" });
        } catch (e) {
            console.warn("Service worker registration failed", e);
        }
        if (!installed) return;
        navigator.storage?.persist?.().catch(() => {}); // so the phone doesn't clear it to make room
        // after the page has what it needs; not over a connection you've asked to go easy on
        setTimeout(async () => {
            await readState();
            if (navigator.onLine && !navigator.connection?.saveData && due()) update();
        }, 3000);
    });
})();
