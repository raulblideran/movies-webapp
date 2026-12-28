// "Do I own this?": scan a disc's barcode on the Releases page and see if it's on the shelf (or was), what it cost and
// what CeX last sold it for. A scan is matched with the barcode saved on a release, and with its CeX link: CeX's
// product ids for discs are their barcodes. The release form's Scan button uses it too, to fill that barcode in. Works offline from the page's saved releases; CeX's last price needs a connection, or the installed app's copy (sw.js).
// The barcode is read here in the browser, by zxing-wasm (js/vendor/zxing, MIT); no picture leaves the phone.
// Needs auth.js, shelf.js and release-dialogs.js.
//
// Scanner.open({ releases, ctx })   ctx: the page's, for ReleaseDialogs (the covers, and opening a release)
// Scanner.read(onCode)              only the barcode: the dialog closes and onCode gets its digits
// Scanner.warm()                    fetch the reader ahead, so the first scan works in a shop with no signal

(function () {
    const { esc } = Auth;
    const { label, money, isSold, saleLine, day } = Shelf;
    const BASE = "/js/vendor/zxing/";
    const VERSION = `?v=${encodeURIComponent(document.documentElement.dataset.assetVersion ?? "")}`;
    const FORMATS = ["EAN13", "UPCA", "EAN8", "UPCE"];

    // ---------- barcodes ----------

    // One form for every way a barcode is written: 13 digits, so a US disc's 12 match with or without the leading 0.
    // Null when it isn't a barcode: the last digit is a check on the others.
    function normalise(text) {
        const digits = String(text ?? "").replace(/[\s-]/g, "");
        if (!/^(\d{8}|\d{12,13})$/.test(digits)) return null;
        const code = digits.padStart(13, "0");
        const sum = [...code.slice(0, 12)].reduce((s, c, i) => s + Number(c) * (i % 2 ? 3 : 1), 0);
        return (10 - (sum % 10)) % 10 === Number(code[12]) ? code : null;
    }

    // As it's written on the disc: without the 0s a shorter one is padded with
    const written = (code) => code.replace(/^00000(?=\d{8}$)/, "").replace(/^0(?=\d{12}$)/, "");
    // a release's barcodes: its own, and CeX's
    const codesOf = (r) => [r.barcode, r.cexSku].map(normalise).filter(Boolean);

    // ---------- the reader ----------

    let reader = null;
    function loadReader() {
        reader ??= new Promise((resolve, reject) => {
            const script = document.createElement("script");
            script.src = `${BASE}reader.js${VERSION}`;
            script.onload = resolve;
            script.onerror = () => reject(new Error("The barcode reader couldn't be loaded"));
            document.head.appendChild(script);
        })
            .then(() => ZXingWASM.prepareZXingModule({ overrides: { locateFile: (file) => `${BASE}${file}${VERSION}` }, fireImmediately: true }))
            .catch((e) => {
                reader = null; // try again next time
                throw e;
            });
        return reader;
    }

    async function read(image) {
        const found = await ZXingWASM.readBarcodes(image, { formats: FORMATS, tryHarder: true, maxNumberOfSymbols: 1 });
        return found.length ? normalise(found[0].text) : null;
    }

    // ---------- the dialog ----------

    function open({ releases, ctx, onCode }) {
        let stream = null, closed = false, run = 0;
        const cameraOff = () => {
            stream?.getTracks().forEach((t) => t.stop());
            stream = null;
        };
        const stop = () => {
            run++; // whatever was still looking gives up
            cameraOff();
        };
        const d = Auth.dialog(onCode ? "Scan the barcode" : "Do I own this?", "", {
            onClose: () => {
                closed = true;
                stop();
            },
        });
        d.root.classList.add("scan-dialog");
        if (ctx) ReleaseDialogs.photoFallback(d.body, ctx);

        // ---------- looking for a barcode ----------

        function scan() {
            stop();
            const mine = run;
            const current = () => !closed && mine === run;
            d.body.innerHTML = `
                <div class="scan-view" data-view>
                    <video playsinline muted aria-label="Camera"></video>
                    <span class="scan-line" aria-hidden="true"></span>
                </div>
                <p class="scan-status muted" data-status role="status">Starting the camera…</p>
                <form class="scan-type">
                    <input class="input" name="code" inputmode="numeric" autocomplete="off" maxlength="20" placeholder="Or type the number" aria-label="The barcode's number">
                    <button type="submit" class="btn">Look it up</button>
                </form>
                <label class="btn btn-small scan-photo">Use a photo<input type="file" accept="image/*" class="sr-only" data-photo></label>`;
            const status = (text, bad = false) => {
                const el = d.$("[data-status]");
                el.textContent = text;
                el.classList.toggle("status-bad", bad);
            };
            const found = (code) => {
                navigator.vibrate?.(60);
                result(code);
            };

            const form = d.$("form");
            form.onsubmit = (e) => {
                e.preventDefault();
                const code = normalise(form.code.value);
                if (code) result(code);
                else status(form.code.value.trim() ? "That isn't a full barcode: check the digits." : "Type the number under the barcode.", true);
            };
            d.$("[data-photo]").onchange = async (e) => {
                const file = e.target.files[0];
                e.target.value = "";
                if (!file) return;
                status("Reading the photo…");
                try {
                    await loadReader();
                    const code = await read(file);
                    if (!current()) return;
                    if (code) found(code);
                    else status("No barcode found in that photo. Get closer, with the bars sharp.", true);
                } catch (err) {
                    console.error("Couldn't read the photo", err);
                    if (current()) status("That photo couldn't be read.", true);
                }
            };

            camera().catch((e) => {
                console.warn("No camera", e);
                if (!current()) return;
                cameraOff(); // typing and photos still work
                d.$("[data-view]")?.remove();
                status(
                    e.name === "NotAllowedError" ? "The camera isn't allowed here. Allow it in the browser's settings for this site, type the number or use a photo."
                    : e.name === "NotFoundError" || !navigator.mediaDevices ? "There's no camera here. Type the number or use a photo."
                    : "The camera couldn't be started. Type the number or use a photo.",
                );
            });

            async function camera() {
                const [cam] = await Promise.all([
                    navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 } } }).then((s) => {
                        // closed, or found another way, while the browser was asking
                        if (current()) return (stream = s);
                        s.getTracks().forEach((t) => t.stop());
                        return null;
                    }),
                    loadReader(),
                ]);
                if (!cam || !current()) return;
                const video = d.$("video");
                video.srcObject = cam;
                await video.play();
                if (!d.$(".status-bad")) status("Point it at the barcode on the back.");

                const canvas = document.createElement("canvas");
                const g = canvas.getContext("2d", { willReadFrequently: true });
                let last = null;
                while (current()) {
                    // a number being typed isn't interrupted by whatever the camera sees
                    if (video.videoWidth && !form.code.value) {
                        canvas.width = video.videoWidth;
                        canvas.height = video.videoHeight;
                        g.drawImage(video, 0, 0);
                        const code = await read(g.getImageData(0, 0, canvas.width, canvas.height));
                        if (!current()) return;
                        if (form.code.value) continue;
                        // the same twice running, so a smudged frame can't pass for another disc
                        if (code && code === last) return found(code);
                        if (code) last = code;
                    }
                    await new Promise((r) => setTimeout(r, 120));
                }
            }
        }

        // ---------- what it is ----------

        const row = (r, extra = "") => `
            <button type="button" class="scan-release" data-open="${r.id}">
                <span class="scan-art release-art${ReleaseDialogs.artClass(r)}">${ReleaseDialogs.art(r, ctx)}</span>
                <span class="scan-text">
                    <strong>${esc(r.name)}</strong>
                    <span class="muted">${esc(label(r))}${!isSold(r) && r.pricePaid != null ? ` · you paid ${money(r.pricePaid)}` : ""}</span>
                    ${isSold(r) ? `<span class="muted">${esc(saleLine(r))}</span>` : ""}${extra}
                </span>
            </button>`;
        const wireRows = (root) =>
            root.querySelectorAll("[data-open]").forEach((b) => (b.onclick = () => ReleaseDialogs.open(ctx.find(Number(b.dataset.open)), ctx)));

        function result(code) {
            stop();
            if (onCode) {
                d.close();
                return onCode(written(code));
            }
            const matches = releases.filter((r) => codesOf(r).includes(code)).sort((a, b) => isSold(a) - isSold(b));
            const owned = matches.filter((r) => !isSold(r));
            const again = `<div class="actions"><button type="button" class="btn btn-primary" data-again>Scan another</button></div>`;
            if (matches.length) {
                d.body.innerHTML = `
                    <p class="scan-verdict ${owned.length ? "is-owned" : "is-gone"}" role="status">${owned.length > 1 ? `You own ${owned.length} of these` : owned.length ? "You own this" : "You used to own this"}</p>
                    <div class="scan-list">${matches.map((r) => row(r)).join("")}</div>
                    <p class="muted" data-cex>Checking CeX's last price…</p>
                    ${again}`;
                wireRows(d.body);
                price(matches.find((r) => r.cexSku)?.cexSku);
            } else {
                const unknown = releases.filter((r) => !isSold(r) && !codesOf(r).length);
                d.body.innerHTML = `
                    <p class="scan-verdict" role="status">Not this exact edition</p>
                    <p class="muted scan-why">Nothing on your shelf has the barcode ${esc(written(code))}. The same film can have several, so check by name:</p>
                    <input type="search" class="input" data-name placeholder="Film or release name" aria-label="Film or release name" autocomplete="off">
                    <div class="scan-list" data-names aria-live="polite"></div>
                    ${unknown.length ? `<p class="field-hint">On your shelf with no barcode saved: ${esc(unknown.slice(0, 5).map((r) => r.name).join(", "))}${unknown.length > 5 ? ` and ${unknown.length - 5} more` : ""}.</p>` : ""}
                    <p class="field-hint"><a class="link" href="https://uk.webuy.com/product-detail?id=${encodeURIComponent(written(code))}" target="_blank" rel="noopener">Look for it at CeX ↗</a></p>
                    ${again}`;
                const list = d.$("[data-names]");
                d.$("[data-name]").oninput = (e) => {
                    const q = e.target.value.trim().toLowerCase();
                    const named = q.length < 2 ? [] : releases.filter((r) => r._search.includes(q)).sort((a, b) => isSold(a) - isSold(b) || a.name.localeCompare(b.name));
                    list.innerHTML = named.length
                        ? named.slice(0, 8).map((r) => row(r)).join("") + (named.length > 8 ? `<p class="field-hint">And ${named.length - 8} more: type a bit more of the name.</p>` : "")
                        : q.length < 2 ? "" : `<p class="muted">Nothing by that name, on the shelf or sold.</p>`;
                    wireRows(list);
                };
            }
            d.$("[data-again]").onclick = scan;
            d.$("[data-again]").focus();
        }

        async function price(sku) {
            const el = d.$("[data-cex]");
            if (!sku) return el.remove(); // no CeX link
            let text;
            try {
                const resp = await fetch(`/api/cex/${encodeURIComponent(sku)}`);
                if (resp.ok) {
                    const c = await resp.json();
                    text = `CeX${c.asOf ? ` on ${day(c.asOf)}` : " today"}: sells for ${money(c.sellPrice)}, gives ${money(c.cashPrice)} cash or ${money(c.exchangePrice)} voucher.`;
                } else text = resp.status === 404 ? "No CeX price recorded for it." : "CeX's last price couldn't be loaded.";
            } catch {
                text = "CeX's last price needs a connection.";
            }
            if (el.isConnected) el.textContent = text;
        }

        scan();
    }

    window.Scanner = { open, read: (onCode) => open({ onCode }), normalise, warm: () => loadReader().catch(() => {}) };
})();
