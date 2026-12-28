// A title's ticket as a picture to send: the poster, a tear line, and the stub with the name, your rating and when
// you saw it, in the current theme's colours, lettering and background. The size of a phone story. It never carries
// what a disc cost, your comments or a watch's notes. Opened by the Share button in the title popup
// (js/title-modal.js), whose look it borrows. Needs auth.js and lists.js.

(function () {
    const W = 1080, H = 1920;
    const TICKET_W = 864, POSTER_H = 1296, STUB_H = 500; // the poster is 2:3, so nothing is cropped off it
    const PAD = 48, NOTCH = 26;
    const SITE = "movies.raulblideran.uk";

    // ---------- the theme, read off the open popup ----------

    function readTheme() {
        const panel = document.getElementById("modalPanel");
        const main = panel.querySelector(".ticket-main");
        // a token as a plain colour (some are color-mix(), which only an element's own colour resolves)
        const probe = main.appendChild(document.createElement("span"));
        const color = (token) => {
            probe.style.color = `var(${token})`;
            return getComputedStyle(probe).color;
        };
        const colors = Object.fromEntries(
            ["surface", "bg", "ink", "ink-2", "accent", "line-strong", "gold", "gold-ink", "tag-cinema", "tag-bogdan"].map((t) => [t, color(`--${t}`)]),
        );
        probe.remove();

        const title = getComputedStyle(document.getElementById("modalTitle"));
        const stretch = parseFloat(title.fontStretch) || 100;
        const tracking = parseFloat(title.letterSpacing) / parseFloat(title.fontSize);
        const paper = getComputedStyle(panel);
        const backdrop = getComputedStyle(document.body, "::before").backgroundImage;
        return {
            colors,
            paper: /^rgba\(.*, 0\)$|^transparent$/.test(paper.backgroundColor) ? colors.surface : paper.backgroundColor,
            radius: Math.min(32, (parseFloat(paper.borderTopLeftRadius) || 0) * 2.5),
            backdrop: backdrop.match(/url\("?([^")]+)"?\)/)?.[1],
            body: getComputedStyle(document.body).fontFamily,
            display: {
                family: title.fontFamily,
                weight: title.fontWeight,
                style: title.fontStyle === "normal" ? "" : "italic ",
                // a canvas only takes the named widths
                stretch: stretch <= 68 ? "extra-condensed " : stretch <= 80 ? "condensed " : "",
                upper: title.textTransform === "uppercase",
                tracking: tracking || 0,
            },
        };
    }

    // ---------- drawing ----------

    async function loadImage(url) {
        const resp = await fetch(url);
        if (!resp.ok) throw new Error(`${resp.status} for ${url}`);
        return createImageBitmap(await resp.blob());
    }

    // like object-fit: cover
    function drawCover(ctx, img, x, y, w, h) {
        const scale = Math.max(w / img.width, h / img.height);
        const sw = w / scale, sh = h / scale;
        ctx.drawImage(img, (img.width - sw) / 2, (img.height - sh) / 2, sw, sh, x, y, w, h);
    }

    const setTracking = (ctx, em, size) => {
        if ("letterSpacing" in ctx) ctx.letterSpacing = `${(em * size).toFixed(2)}px`;
    };

    function ellipsize(ctx, text, max) {
        if (ctx.measureText(text).width <= max) return text;
        while (text && ctx.measureText(`${text}…`).width > max) text = text.slice(0, -1);
        return `${text.trimEnd()}…`;
    }

    function wrap(ctx, text, max) {
        const lines = [];
        let line = "";
        for (const word of text.split(/\s+/)) {
            const longer = line ? `${line} ${word}` : word;
            if (!line || ctx.measureText(longer).width <= max) line = longer;
            else {
                lines.push(line);
                line = word;
            }
        }
        return [...lines, line];
    }

    // The name as big as it fits: a short one on one big line, then two lines, three once it's small
    function fitName(ctx, name, font, maxW, maxH) {
        let size = 148, lines;
        for (; ; size -= 4) {
            ctx.font = font(size);
            setTracking(ctx, font.tracking, size);
            lines = wrap(ctx, name, maxW);
            const fits = lines.length <= (size > 92 ? 1 : size > 56 ? 2 : 3) && lines.length * size * 1.08 <= maxH && lines.every((l) => ctx.measureText(l).width <= maxW);
            if (fits || size <= 44) break;
        }
        if (lines.length > 3) lines = [...lines.slice(0, 2), lines.slice(2).join(" ")];
        return { size, lines: lines.map((l) => ellipsize(ctx, l, maxW)) };
    }

    function ticketShape(ctx, w, h, tear, r) {
        ctx.beginPath();
        ctx.roundRect(0, 0, w, h, r);
        ctx.clip();
        // the notches where the stub tears off
        const notches = new Path2D();
        notches.rect(0, 0, w, h);
        for (const x of [0, w]) {
            notches.moveTo(x + NOTCH, tear);
            notches.arc(x, tear, NOTCH, 0, Math.PI * 2);
        }
        ctx.clip(notches, "evenodd");
    }

    function drawTicket(row, theme, poster) {
        const top = poster ? POSTER_H : 0;
        const canvas = document.createElement("canvas");
        canvas.width = TICKET_W;
        canvas.height = top + STUB_H;
        const ctx = canvas.getContext("2d");
        const { colors: c, display } = theme;
        const watchlist = row.list === "watchlist";
        const golden = !watchlist && row.rating > 10; // an 11 is a golden ticket
        const ink = golden ? c["gold-ink"] : c.ink;
        const quiet = golden ? c["gold-ink"] : c["ink-2"];

        if (poster) ticketShape(ctx, TICKET_W, canvas.height, top, theme.radius);
        else ticketShape(ctx, TICKET_W, canvas.height, STUB_H / 2, theme.radius);

        ctx.fillStyle = golden ? c.gold : theme.paper;
        ctx.fillRect(0, 0, TICKET_W, canvas.height);
        if (golden) {
            const sheen = ctx.createLinearGradient(0, top, TICKET_W, canvas.height);
            sheen.addColorStop(0, "rgba(255, 255, 255, 0.22)");
            sheen.addColorStop(0.5, "rgba(255, 255, 255, 0)");
            sheen.addColorStop(1, "rgba(0, 0, 0, 0.14)");
            ctx.fillStyle = sheen;
            ctx.fillRect(0, top, TICKET_W, STUB_H);
        }
        if (poster) {
            drawCover(ctx, poster, 0, 0, TICKET_W, POSTER_H);
            ctx.strokeStyle = golden ? c["gold-ink"] : c["line-strong"];
            ctx.lineWidth = 4;
            ctx.setLineDash([14, 12]);
            ctx.beginPath();
            ctx.moveTo(NOTCH + 12, top + 2);
            ctx.lineTo(TICKET_W - NOTCH - 8, top + 2);
            ctx.stroke();
        }

        ctx.textBaseline = "alphabetic";
        const displayFont = (size) => `${display.style}${display.weight} ${display.stretch}${size}px ${display.family}`;
        displayFont.tracking = display.tracking;
        const bodyFont = (size, weight = 400) => `${weight} ${size}px ${theme.body}`;
        const cased = (s) => (display.upper ? s.toUpperCase() : s);
        const inner = TICKET_W - PAD * 2;
        const bottom = canvas.height - PAD;

        // the name, across the top of the stub
        const name = fitName(ctx, cased(row.name), displayFont, inner, 170);
        ctx.fillStyle = ink;
        let y = top + PAD - 6;
        for (const line of name.lines) {
            y += name.size * (y === top + PAD - 6 ? 0.92 : 1.08);
            ctx.fillText(line, PAD, y);
        }
        // the year and who made it, under the name
        const makers = row.directors?.length ? `${row.type === "Series" ? "Created" : "Directed"} by ${row.directors.slice(0, 2).join(", ")}` : "";
        setTracking(ctx, 0, 1);
        ctx.font = bodyFont(32);
        ctx.fillStyle = quiet;
        ctx.fillText(ellipsize(ctx, [row.releaseYear, makers].filter(Boolean).join(" · "), inner), PAD, y + 24 + name.size * 0.2 + 14);

        // the verdict, bottom right
        let verdictW = 0;
        ctx.textAlign = "right";
        if (watchlist) {
            ctx.fillStyle = c.accent;
            ctx.font = displayFont(58);
            setTracking(ctx, display.tracking, 58);
            const lines = [cased("On the"), cased("watchlist")];
            verdictW = Math.max(...lines.map((l) => ctx.measureText(l).width));
            lines.forEach((l, i) => ctx.fillText(l, TICKET_W - PAD, bottom - (1 - i) * 62));
        } else if (row.rating != null) {
            ctx.fillStyle = golden ? ink : c.accent;
            setTracking(ctx, 0, 1);
            ctx.font = displayFont(52);
            const outOf = ctx.measureText("/10").width;
            ctx.fillText("/10", TICKET_W - PAD, bottom);
            ctx.font = displayFont(190);
            const score = String(row.rating);
            ctx.fillText(score, TICKET_W - PAD - outOf - 10, bottom);
            verdictW = outOf + 10 + ctx.measureText(score).width;
        }
        ctx.textAlign = "left";
        setTracking(ctx, 0, 1);

        // the facts, bottom left, up from the site's name
        const factsW = inner - (verdictW ? verdictW + 36 : 0);
        ctx.fillStyle = quiet;
        ctx.font = bodyFont(25);
        ctx.fillText(ellipsize(ctx, SITE, factsW), PAD, bottom);

        const last = watchlist ? null : (row.watches ?? []).filter((w) => w.date).pop(); // dated ones come in date order
        const seen = watchlist || !row.watchCount ? "" : row.watchCount === 1 ? "Seen once" : `Seen ${row.watchCount} times`;
        ctx.font = bodyFont(30);
        const when = [last ? TitleModal.formatLongDate(last.date) : "", seen].filter(Boolean);
        const lines = ctx.measureText(when.join(" · ")).width <= factsW ? [when.join(" · ")].filter(Boolean) : when;
        const marks = [last?.inCinema && ["In the cinema", c["tag-cinema"]], last?.withBogdan && ["With Bogdan", c["tag-bogdan"]]].filter(Boolean);

        let fy = bottom - 46;
        if (marks.length) {
            ctx.font = bodyFont(29, 600);
            let x = PAD;
            for (const [text, tag] of marks) {
                const w = ctx.measureText(text).width;
                if (x > PAD && x + 26 + w > PAD + factsW) [x, fy] = [PAD, fy - 38];
                ctx.fillStyle = golden ? ink : tag;
                ctx.beginPath();
                ctx.arc(x + 8, fy - 10, 8, 0, Math.PI * 2);
                ctx.fill();
                ctx.fillText(text, x + 26, fy);
                x += 26 + w + 30;
            }
            fy -= 38;
        }
        ctx.font = bodyFont(30);
        ctx.fillStyle = ink;
        for (const line of lines.reverse()) {
            ctx.fillText(ellipsize(ctx, line, factsW), PAD, fy);
            fy -= 38;
        }
        return canvas;
    }

    // The whole picture, as a PNG blob. posterMissing says the title has a poster that couldn't be fetched.
    async function make(row) {
        const theme = readTheme();
        const d = theme.display;
        const [poster, backdrop] = await Promise.all([
            row.posterUrl ? loadImage(row.posterUrl.replace("/w500/", "/w780/")).catch(() => null) : null,
            theme.backdrop ? loadImage(theme.backdrop).catch(() => null) : null,
            // the lettering has to be there before a canvas can use it
            document.fonts.load(`${d.style}${d.weight} ${d.stretch}60px ${d.family}`, row.name).catch(() => {}),
            document.fonts.load(`400 30px ${theme.body}`).catch(() => {}),
            document.fonts.load(`600 30px ${theme.body}`).catch(() => {}),
        ]);

        const canvas = document.createElement("canvas");
        canvas.width = W;
        canvas.height = H;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = theme.colors.bg;
        ctx.fillRect(0, 0, W, H);
        if (backdrop) {
            ctx.imageSmoothingEnabled = backdrop.width > 100; // Minecraft's is a few big pixels
            ctx.imageSmoothingQuality = "high";
            drawCover(ctx, backdrop, 0, 0, W, H);
            ctx.imageSmoothingEnabled = true;
        }
        const ticket = drawTicket(row, theme, poster);
        ctx.shadowColor = "rgba(0, 0, 0, 0.45)";
        ctx.shadowBlur = 60;
        ctx.shadowOffsetY = 18;
        ctx.drawImage(ticket, (W - TICKET_W) / 2, Math.round((H - ticket.height) / 2));

        const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
        if (!blob) throw new Error("the browser couldn't save the picture");
        return { blob, posterMissing: !!row.posterUrl && !poster };
    }

    // ---------- the dialog ----------

    const fileName = (row) =>
        `${[row.name, row.releaseYear].filter(Boolean).join(" ").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "ticket"}.png`;

    async function open(row) {
        const link = new URL(Lists.link(row), location.origin).href;
        let url = null, closed = false;
        const d = Auth.dialog(
            "Share this ticket",
            `<div class="share-ticket">
                <div class="share-picture" data-picture aria-live="polite"><p class="muted pulse">Printing the ticket…</p></div>
                <div class="share-side">
                    <p class="muted" data-note hidden></p>
                    <button type="button" class="btn btn-primary" data-share hidden>Share</button>
                    <a class="btn" data-save hidden>Save picture</a>
                    <button type="button" class="btn" data-copy>Copy link</button>
                </div>
            </div>`,
            {
                onClose: () => {
                    closed = true;
                    if (url) URL.revokeObjectURL(url);
                },
            },
        );
        d.root.classList.add("share-dialog");
        const note = (text) => {
            d.$("[data-note]").textContent = text;
            d.$("[data-note]").hidden = false;
        };
        d.$("[data-copy]").onclick = async () => {
            try {
                await navigator.clipboard.writeText(link);
                Auth.showSuccess("Link copied");
            } catch {
                note(link); // no clipboard here: the link itself, to copy by hand
            }
        };

        let made;
        try {
            made = await make(row);
        } catch (e) {
            console.error("Couldn't make the ticket", e);
            if (!closed) d.$("[data-picture]").innerHTML = `<p class="muted">The picture couldn't be made. The link still works.</p>`;
            return;
        }
        if (closed) return;
        url = URL.createObjectURL(made.blob);
        const img = new Image(W, H);
        img.src = url;
        img.alt = `Ticket for ${row.name}`;
        d.$("[data-picture]").replaceChildren(img);
        if (made.posterMissing) note("The poster couldn't be loaded, so the ticket is without it.");

        const save = d.$("[data-save]");
        save.href = url;
        save.download = fileName(row);
        save.hidden = false;

        const file = new File([made.blob], fileName(row), { type: "image/png" });
        if (navigator.canShare?.({ files: [file] })) {
            const share = d.$("[data-share]");
            share.hidden = false;
            share.onclick = async () => {
                try {
                    await navigator.share({ files: [file], text: `${row.name}\n${link}` });
                } catch (e) {
                    if (e.name !== "AbortError") Auth.showError("Couldn't share it. Save the picture instead.");
                }
            };
        }
    }

    window.TicketImage = { open, make };
})();
