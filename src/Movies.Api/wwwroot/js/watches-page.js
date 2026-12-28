// The Watches page (/watches), for editors: every watch of every title in one table, to filter by title,
// date the ones with no date, change or delete. A row opens the watch in a dialog (js/watch-dialog.js);
// its bin button deletes it. ?title=<id> shows one title's watches (the title popup links here).

(function () {
    const { api, esc } = Auth;
    let titles = [];
    let rows = []; // [{ watch, title, nth }], every watch
    const filter = { titleId: null, q: "" }; // the rest are in filters (js/filters.js)
    let sort = { key: "date", dir: "desc" };

    const $ = (id) => document.getElementById(id);
    const fmt = new Intl.NumberFormat("en-GB");

    // ---------- toasts (the same slots as the list pages) ----------

    function toast(id, message, action, ms) {
        const el = $(id);
        el.textContent = message;
        if (action) {
            const b = document.createElement("button");
            b.type = "button";
            b.className = "toast-action";
            b.textContent = action.label;
            b.onclick = () => {
                el.classList.add("hidden");
                action.run();
            };
            el.append(" ", b);
        }
        el.classList.remove("hidden");
        clearTimeout(el._timer);
        el._timer = setTimeout(() => el.classList.add("hidden"), action ? 8000 : ms);
    }
    const showError = (m) => toast("error", m, null, 8000);
    const showSuccess = (m, action) => toast("success", m, action, 3000);

    // ---------- data ----------

    async function load() {
        titles = await Lists.loadAll();
        rows = [];
        for (const t of titles) {
            // numbered in date order, the undated ones after: "watch 3 of 5"
            (t.watches ?? []).forEach((w, i) => rows.push({ watch: w, title: t, nth: i + 1, of: t.watches.length }));
        }
        renderStats();
        filters.load();
        render();
    }

    function renderStats() {
        const all = rows.map((r) => r.watch);
        const year = String(new Date().getFullYear());
        const stats = [
            [fmt.format(all.length), "watches"],
            [fmt.format(all.filter((w) => !w.date).length), "dates unknown"],
            [fmt.format(all.filter((w) => w.date?.startsWith(year)).length), `in ${year}`],
            [fmt.format(all.filter((w) => w.withBogdan).length), "with Bogdan"],
            [fmt.format(all.filter((w) => w.inCinema).length), "in the cinema"],
        ];
        $("stats").innerHTML = stats.map(([v, l]) => `<div class="stat"><dt>${l}</dt><dd>${v}</dd></div>`).join("");
    }

    // One option each, sharing ?show=: they're separate facts, so picking two shows the watches that are both
    const fact = (key, label, test) => ({ key, label, param: "show", values: [key], options: () => [[key, label]], test: (r) => test(r.watch) });
    const filters = Filters.create({
        groups: [
            fact("undated", "Date unknown", (w) => !w.date),
            fact("bogdan", "With Bogdan", (w) => w.withBogdan),
            fact("cinema", "In the cinema", (w) => w.inCinema),
            fact("notes", "With notes", (w) => !!w.notes),
            {
                key: "year", label: "Year",
                options: () => [...new Set(rows.map((r) => r.watch.date?.slice(0, 4)).filter(Boolean))].sort().reverse().map((y) => [y, y]),
                test: (r, y) => !!r.watch.date?.startsWith(y),
            },
        ],
        rows: () => rows,
        text: (r) => typed(r),
        noun: ["watch", "watches"],
        onChange: () => render(),
    });

    // the title picked, or what's typed: part of a title's name or of the notes
    function typed({ watch: w, title: t }) {
        if (filter.titleId != null) return t.id === filter.titleId;
        const q = filter.q.toLowerCase();
        return !q || t.name.toLowerCase().includes(q) || (w.notes ?? "").toLowerCase().includes(q);
    }

    // ---------- the table ----------

    const columns = [
        {
            key: "date",
            label: "Date",
            value: (r) => r.watch.date,
            html: (r) => (r.watch.date ? `<time datetime="${r.watch.date}">${esc(WatchDialog.label(r.watch))}</time>` : `<span class="watch-unknown">Date unknown</span>`),
        },
        {
            key: "title",
            label: "Title",
            value: (r) => r.title.name,
            html: (r) => `
                <span class="watch-title">
                    ${r.title.posterUrl ? `<img src="${esc(r.title.posterUrl.replace("/w500/", "/w92/"))}" alt="" loading="lazy">` : `<span class="watch-title-blank"></span>`}
                    <span>${esc(r.title.name)}${r.title.releaseYear ? ` <span class="faint">${r.title.releaseYear}</span>` : ""}</span>
                </span>`,
            wrap: true,
        },
        { key: "nth", label: "Watch", value: (r) => r.nth, html: (r) => `${r.nth} <span class="faint">of ${r.of}</span>`, num: true },
        { key: "bogdan", label: "Bogdan", value: (r) => (r.watch.withBogdan ? "Yes" : ""), html: (r) => (r.watch.withBogdan ? `<span class="tag tag-bogdan">With Bogdan</span>` : "") },
        { key: "cinema", label: "Cinema", value: (r) => (r.watch.inCinema ? "Yes" : ""), html: (r) => (r.watch.inCinema ? `<span class="tag tag-cinema">Cinema</span>` : "") },
        { key: "notes", label: "Notes", value: (r) => r.watch.notes ?? "", wrap: true },
        {
            key: "actions",
            label: "",
            value: () => "",
            html: (r) => `<button type="button" class="btn btn-small btn-icon" data-delete="${r.watch.id}" aria-label="Delete this watch of ${esc(r.title.name)}" title="Delete this watch">${binIcon}</button>`,
        },
    ];
    const binIcon = `<svg viewBox="0 0 24 24" aria-hidden="true" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg>`;

    function render() {
        renderPicked();
        const list = rows.filter((r) => typed(r) && filters.matches(r));
        filters.count(list.length, rows.length);
        const table = $("watchesTable");
        if (!list.length) {
            table.innerHTML = `<div class="empty"><h2>No watches here</h2><p class="muted">${rows.length ? "Try another title, year or filter." : "Add a watch from a title's popup, or with Add a watch."}</p></div>`;
            return;
        }
        Shelf.renderTable(table, {
            rows: list,
            columns: Auth.me.canEdit ? columns : columns.filter((c) => c.key !== "actions"),
            sort,
            caption: "Watches",
            onSort: (s) => {
                if (s.key === "actions") return;
                sort = s;
                render();
            },
            onRow: (r) => Auth.me.canEdit && edit(r),
        });
        table.querySelector('[data-sort-key="actions"]')?.setAttribute("tabindex", "-1");
        table.querySelectorAll("[data-delete]").forEach((b) => {
            b.onclick = (e) => {
                e.stopPropagation(); // not the row's click, which opens the watch
                const r = rows.find((x) => x.watch.id === Number(b.dataset.delete));
                if (r) remove(r);
            };
            b.onkeydown = (e) => e.stopPropagation();
        });
        writeUrl();
    }

    // ---------- filtering by title ----------

    const search = $("watchSearch");
    const titleList = $("watchTitleList");

    function renderPicked() {
        const el = $("pickedTitle");
        const t = titles.find((x) => x.id === filter.titleId);
        el.classList.toggle("hidden", !t);
        if (!t) return (el.innerHTML = "");
        el.innerHTML = `Showing <strong>${esc(t.name)}</strong> <button type="button" class="link" data-unpick>Show every title</button>`;
        el.querySelector("[data-unpick]").onclick = () => {
            filter.titleId = null;
            search.value = "";
            filter.q = "";
            render();
        };
    }

    function suggest() {
        const q = search.value.trim().toLowerCase();
        const hits = q ? titles.filter((t) => t.name.toLowerCase().includes(q) && t.watches?.length).sort((a, b) => a.name.localeCompare(b.name)).slice(0, 8) : [];
        titleList.innerHTML = hits
            .map((t) => `<li role="option"><button type="button" data-pick="${t.id}">${esc(t.name)}${t.releaseYear ? ` <span class="faint">${t.releaseYear}</span>` : ""} <span class="faint">· ${t.watches.length}×</span></button></li>`)
            .join("");
        titleList.classList.toggle("hidden", hits.length === 0);
        search.setAttribute("aria-expanded", String(hits.length > 0));
    }

    search.addEventListener("input", () => {
        filter.titleId = null;
        filter.q = search.value.trim();
        suggest();
        render();
    });
    search.addEventListener("focus", suggest);
    search.addEventListener("blur", () => setTimeout(() => titleList.classList.add("hidden"), 120));
    search.addEventListener("keydown", (e) => {
        if (e.key === "Escape") titleList.classList.add("hidden");
    });
    titleList.addEventListener("mousedown", (e) => e.preventDefault());
    titleList.addEventListener("click", (e) => {
        const b = e.target.closest("[data-pick]");
        if (!b) return;
        pickTitle(Number(b.dataset.pick));
    });
    function pickTitle(id) {
        const t = titles.find((x) => x.id === id);
        if (!t) return;
        filter.titleId = id;
        filter.q = "";
        search.value = t.name;
        titleList.classList.add("hidden");
        render();
    }

    function writeUrl() {
        const p = new URLSearchParams();
        if (filter.titleId != null) p.set("title", filter.titleId);
        else if (filter.q) p.set("q", filter.q);
        filters.write(p);
        history.replaceState(null, "", location.pathname + (p.size ? `?${p}` : ""));
    }

    // ---------- editing ----------

    async function saved(message, action) {
        await load();
        showSuccess(message, action);
    }

    function edit(r) {
        WatchDialog.open({
            title: r.title,
            watch: r.watch,
            onSaved: (fresh, { deleted }) => saved(deleted ? `Deleted a watch of ${fresh.name}` : `Saved the watch of ${fresh.name}`),
        });
    }

    async function remove(r) {
        const sure = await Auth.confirm({
            title: "Delete this watch?",
            message: `${WatchDialog.label(r.watch)} · ${r.title.name} (watch ${r.nth} of ${r.of}). It comes off the title's history and its count.`,
            confirmLabel: "Delete",
            danger: true,
        });
        if (!sure) return;
        try {
            const { date, withBogdan, inCinema, notes } = r.watch;
            await api("DELETE", `/api/watches/${r.watch.id}`);
            // Undo adds it back (as a new watch: the same day, Bogdan, cinema and notes)
            await saved(`Deleted a watch of ${r.title.name}`, {
                label: "Undo",
                run: async () => {
                    try {
                        await api("POST", `/api/titles/${r.title.id}/watches`, { date, withBogdan, inCinema, notes });
                        await saved(`Put the watch of ${r.title.name} back`);
                    } catch (e) {
                        showError(e.message);
                    }
                },
            });
        } catch (e) {
            showError(e.message);
        }
    }

    $("addWatch").onclick = () =>
        WatchDialog.open({
            title: titles.find((t) => t.id === filter.titleId) ?? null,
            titles,
            onSaved: (fresh) => saved(`Added a watch of ${fresh.name} (${fresh.watchCount} in all)`),
        });

    // ---------- start: editors only (offline, when nobody can be asked who they are, to read) ----------

    let started = false;
    document.addEventListener("auth-changed", async (e) => {
        const me = e.detail;
        const shown = me.canEdit || me.offline;
        $("signedOut").classList.toggle("hidden", !!shown);
        $("watchesUi").classList.toggle("hidden", !shown);
        $("addWatch").classList.toggle("hidden", !me.canEdit);
        if (!shown) {
            $("signedOut").querySelector("[data-login]").onclick = () => (Auth.mustEnrolMfa() ? Auth.openMfaSetup() : Auth.openLogin());
            $("signedOut").querySelector("[data-login]").textContent = Auth.mustEnrolMfa() ? "Set up 2FA to edit" : "Sign in";
            return;
        }
        if (started) return rows.length && render(); // editing came or went with the connection
        started = true;
        const p = new URLSearchParams(location.search);
        filters.read(p);
        try {
            await load();
        } catch (err) {
            showError(`Couldn't load the watches: ${err.message}`);
            return;
        }
        if (p.get("title")) pickTitle(Number(p.get("title")));
        else if (p.get("q")) {
            search.value = filter.q = p.get("q");
            render();
        }
    });
})();
