// The collection's other ways of looking, shared by the Watchlog, the Watchlist and Releases (the stage is
// js/stage.js, Covers and Table are drawn by each page):
//   spines   shelves of spines, with a divider for each year, letter or score, whichever the sort goes by
//   flow     cover flow: one cover facing you, the rest turned away to either side
//   wall     every cover, edge to edge
//   scenes   the films' wide artwork as tiles
//
//   Views.render(kind, container, rows, { source, sort, onOpen })
//   Views.select(id)   brings one into view (the popup's previous/next)
//   Views.reset()      cover flow starts again from the first
// A source says how to draw a row: Views.titles below, or js/releases.js's own for discs. Needs shelf.js, stage.js.

(function () {
    const TMDB = "https://image.tmdb.org/t/p";
    const esc = (v) => Shelf.esc(v);
    const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

    // Every view the switch can offer
    const LIST = { stage: "Stage", grid: "Covers", spines: "Spines", flow: "Cover flow", wall: "Wall", scenes: "Scenes", table: "Table" };

    // The banner for the view on screen (html[data-banner] and [data-layout], css/stage.css). The page's head has
    // already set it for the first paint, and says which windows have room for the tall one (tallBanner).
    let current = null;
    function setBanner(view = current) {
        current = view;
        const root = document.documentElement.dataset;
        root.layout = view === "grid" ? "sheet" : view === "table" ? "table" : "view";
        root.banner = root.layout === "sheet" && tallBanner.matches ? "full" : "slim";
    }
    tallBanner.addEventListener("change", () => current && setBanner());

    const options = (first) => [first, ...Object.keys(LIST).filter((v) => v !== first)].map((v) => [v, LIST[v]]);

    const titles = {
        kind: "titles",
        name: (r) => r.name,
        cover: (r, size = 342) =>
            r.posterPath ? `<img src="${TMDB}/w${size}${esc(r.posterPath)}" alt="" loading="lazy" draggable="false">`
            : r.posterUrl ? `<img src="${esc(r.posterUrl)}" alt="" loading="lazy" draggable="false">`
            : `<span class="strip-name">${esc(r.name)}</span>`,
        line: (r) => [r.releaseYear, r.type === "Series" ? "Series" : "", TitleModal.runtimeText(r)].filter(Boolean).join(", "),
        badge: (r) => TitleModal.ratingHtml(r),
        backdrop: (r) => r.backdropPath,
        // a longer film has a thicker spine, and a series grows with its seasons
        spine: (r) => ({
            width: r.type === "Series" ? clamp(40 + (r.seasons ?? 1) * 5, 44, 80) : clamp(20 + (r.runtime ?? 100) / 6, 32, 54),
            foot: r.rating ?? "",
        }),
        // the more it has been watched, the bigger it hangs
        weight: (r) => (r.watchCount >= 5 ? 3 : r.watchCount >= 3 ? 2 : 1),
        wallNote: "The more often you've watched it, the bigger it hangs.",
        group: (sort) => Stage.groupOf(sort),
    };

    let root = null, kind = null, rows = [], opts = {}, source = titles;
    const rowOf = (el) => rows.find((r) => r.id === Number(el?.dataset.id));
    const label = (r) => [source.name(r), source.line(r)].filter(Boolean).join(", ");

    // ---------- spines ----------

    function spines() {
        const of = source.group(opts.sort);
        let last;
        root.innerHTML = `<div class="spine-case">${rows
            .map((r) => {
                const s = source.spine(r);
                const spine = `<button type="button" class="spine ${s.cls ?? ""}" data-id="${r.id}" style="--w:${Math.round(s.width)}px" aria-label="${esc(label(r))}">
                    <span class="spine-art" aria-hidden="true">${source.cover(r, 185)}</span>
                    ${s.cap ? `<span class="spine-cap">${esc(s.cap)}</span>` : ""}
                    <span class="spine-name">${esc(source.name(r))}</span>
                    <span class="spine-foot">${esc(s.foot)}</span>
                </button>`;
                const group = of?.(r);
                if (group == null || group === last) return spine;
                last = group;
                return `<span class="spine-lead"><h3 class="spine-tab"><span>${esc(group)}</span></h3>${spine}</span>`; // never a divider alone at a row's end
            })
            .join("")}</div><div class="spine-peek" aria-hidden="true"></div>`;

        // the cover, held out beside the spine you point at
        const peek = root.querySelector(".spine-peek");
        const show = (e) => {
            const el = e.target.closest?.(".spine");
            if (!el || (e.type === "pointerover" ? e.pointerType !== "mouse" : !el.matches(":focus-visible"))) return;
            const r = rowOf(el);
            peek.innerHTML = `<span class="spine-peek-cover">${source.cover(r)}</span><strong>${esc(source.name(r))}</strong><span>${esc(source.line(r))}</span>`;
            const at = el.getBoundingClientRect(), w = peek.offsetWidth, h = peek.offsetHeight;
            const left = at.right + 14 + w < innerWidth ? at.right + 14 : at.left - 14 - w;
            peek.style.transform = `translate(${Math.max(8, left)}px, ${clamp(at.bottom - h, 8, innerHeight - h - 8)}px)`;
            peek.classList.add("is-on");
        };
        const hide = () => peek.classList.remove("is-on");
        const box = root.querySelector(".spine-case");
        box.addEventListener("pointerover", show);
        box.addEventListener("focusin", show);
        box.addEventListener("pointerleave", hide);
        box.addEventListener("focusout", hide);
    }

    // ---------- the wall ----------

    // Few covers hang large, many hang small: as many across as makes the wall about a screen tall, up to a limit
    function hang() {
        if (kind !== "wall" || !root?.isConnected) return;
        const cells = rows.reduce((n, r) => n + source.weight(r) ** 2, 0);
        const most = innerWidth > 1900 ? 18 : innerWidth > 1000 ? 14 : innerWidth > 640 ? 9 : 5;
        root.style.setProperty("--cols", clamp(Math.round(Math.sqrt(cells * 1.5 * (innerWidth / innerHeight))), 3, most));
    }
    addEventListener("resize", hang);

    function wall() {
        const mixed = rows.some((r) => source.weight(r) > 1);
        root.innerHTML = `${mixed && source.wallNote ? `<p class="wall-note">${esc(source.wallNote)}</p>` : ""}<div class="wall">${rows
            .map((r) => `<button type="button" class="wall-item is-${source.weight(r)}" data-id="${r.id}" aria-label="${esc(label(r))}">${source.cover(r)}<span class="wall-name" aria-hidden="true">${esc(source.name(r))}</span></button>`)
            .join("")}</div>`;
        hang();
    }

    // ---------- scenes ----------

    function scenes() {
        root.innerHTML = `<div class="scenes">${rows
            .map((r) => {
                const path = source.backdrop(r);
                const art = path ? `<img src="${TMDB}/w780${esc(path)}" alt="" loading="lazy">` : `<span class="scene-poster">${source.cover(r)}</span>`;
                return `<button type="button" class="scene" data-id="${r.id}">
                    <span class="scene-art" aria-hidden="true">${art}</span>
                    ${source.inset ? `<span class="scene-disc" aria-hidden="true">${source.cover(r)}</span>` : ""}
                    <span class="scene-text"><span class="scene-name">${esc(source.name(r))}</span><span class="scene-line">${esc(source.line(r))}</span></span>
                    ${source.badge(r)}
                </button>`;
            })
            .join("")}</div>`;
        // offline, only covers are saved
        root.querySelectorAll(".scene-art > img").forEach((img) => {
            img.onerror = () => {
                const r = rowOf(img.closest(".scene"));
                if (r) img.outerHTML = `<span class="scene-poster">${source.cover(r)}</span>`;
            };
        });
    }

    // ---------- cover flow ----------

    const SIDE = 8; // covers shown either side
    let flowId = null;
    const flowIndex = () => Math.max(0, rows.findIndex((r) => r.id === flowId));

    function flow() {
        root.innerHTML = `
            <div class="flow-room" role="listbox" aria-label="Covers" aria-orientation="horizontal">${rows
                .map((r) => `<button type="button" role="option" class="flow-item" data-id="${r.id}" tabindex="-1" aria-label="${esc(label(r))}" hidden><span class="flow-cover">${source.cover(r)}${Shelf.coverOpen}</span><span class="flow-mirror" aria-hidden="true"><span class="flow-cover">${source.cover(r)}</span></span></button>`)
                .join("")}</div>
            <div class="flow-caption"></div>
            <input type="range" class="flow-slider" min="0" max="${rows.length - 1}" aria-label="Move through the covers"${rows.length < 2 ? " hidden" : ""}>`;
        const room = root.querySelector(".flow-room");
        const slider = root.querySelector(".flow-slider");
        slider.oninput = () => turn(Number(slider.value));

        room.onkeydown = (e) => {
            const i = flowIndex();
            const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: rows.length - 1 }[e.key];
            if (to == null) return;
            e.preventDefault();
            turn(to, { focus: true });
        };
        // drag or swipe the row; a drag isn't a click on the cover it ends on
        let drag = null, dragged = false;
        room.onpointerdown = (e) => {
            drag = { x: e.clientX, from: flowIndex() };
            dragged = false;
        };
        room.onpointermove = (e) => {
            if (!drag) return;
            if (e.pointerType === "mouse" && !e.buttons) return (drag = null);
            const by = drag.x - e.clientX;
            if (Math.abs(by) > 10) dragged = true;
            if (dragged) turn(drag.from + Math.round(by / 56));
        };
        room.onpointerup = room.onpointercancel = () => (drag = null);
        // a sideways swipe on a trackpad (up and down still scrolls the page)
        let wheel = 0;
        room.addEventListener("wheel", (e) => {
            if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
            e.preventDefault();
            wheel += e.deltaX;
            const by = Math.trunc(wheel / 50);
            if (by) turn(flowIndex() + by);
            wheel -= by * 50;
        }, { passive: false });
        room.onclick = (e) => {
            const el = e.target.closest(".flow-item");
            if (!el || dragged) return;
            const row = rowOf(el);
            const open = row.id === flowId || e.target.closest(".cover-open");
            if (row.id !== flowId) turn(rows.indexOf(row), { focus: true });
            if (open) opts.onOpen(row);
        };
        turn(flowIndex());
    }

    function turn(to, { focus = false } = {}) {
        const i = clamp(to, 0, rows.length - 1);
        const row = rows[i];
        flowId = row.id;
        [...root.querySelector(".flow-room").children].forEach((el, k) => {
            const d = k - i;
            el.hidden = Math.abs(d) > SIDE;
            el.setAttribute("aria-selected", String(d === 0));
            el.classList.toggle("is-left", d < 0);
            el.tabIndex = d === 0 ? 0 : -1;
            if (el.hidden) return;
            el.style.setProperty("--d", d);
            el.style.setProperty("--side", Math.sign(d));
            el.style.zIndex = SIDE + 1 - Math.abs(d);
            if (d === 0 && focus) el.focus({ preventScroll: true });
        });
        root.querySelector(".flow-caption").innerHTML = `<h2>${esc(source.name(row))}</h2><p>${esc(source.line(row))}</p>${source.badge(row)}`;
        const slider = root.querySelector(".flow-slider");
        slider.value = i;
        slider.setAttribute("aria-valuetext", source.name(row));
    }

    // ---------- shared ----------

    const DRAW = { spines, wall, scenes, flow };

    function render(view, container, data, options) {
        const active = root?.isConnected && root.contains(document.activeElement) ? document.activeElement.dataset.id : null;
        kind = view;
        rows = data;
        opts = options;
        source = options.source ?? titles;
        root = document.createElement("section");
        root.className = `view view-${view} of-${source.kind}`;
        root.setAttribute("aria-label", LIST[view]);
        container.replaceChildren(root);
        if (view !== "flow")
            root.onclick = (e) => {
                const row = rowOf(e.target.closest("[data-id]"));
                if (row) opts.onOpen(row);
            };
        DRAW[view]();
        if (active) root.querySelector(`[data-id="${active}"]`)?.focus({ preventScroll: true });
    }

    window.Views = {
        LIST, options, setBanner, titles, render,
        has: (view) => view in DRAW,
        reset: () => (flowId = null),
        select(id) {
            if (!root?.isConnected) return;
            if (kind === "flow") {
                const i = rows.findIndex((r) => r.id === id);
                if (i >= 0) turn(i);
            } else root.querySelector(`[data-id="${id}"]`)?.scrollIntoView({ block: "center" });
        },
    };
})();
