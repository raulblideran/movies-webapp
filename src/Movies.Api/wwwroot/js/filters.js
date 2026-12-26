// The filters, on every page that has them: the choices, what matches them, how many each would leave, and the
// controls. A page describes its groups and gives its rows; this draws them and calls back when something changes.
//
//   const filters = Filters.create({
//       groups: [{ key, label, options: () => [[value, label], …], test: (row, value) => bool, … }],
//       rows: () => every row,  text: (row) => matches what's typed in the search box,
//       noun: ["title", "titles"],  onChange: () => redraw, then filters.count(shown, total) });
//
// Several choices in a group match any of them; different groups narrow each other. A group can also have:
//   param    its name in the address (default: key). Groups can share one, each knowing its own values
//   single   one choice only, always one on (def, its default)
//   scope    says what the page is about, so "12 of 130" counts within it
//   when     () => bool: whether to offer it. A group not offered lets go of its choices
//   pin      always open, at the top
//   look     "pair" (two buttons side by side, one at a time) or "score" (a button for each rating, any of them); else a checklist
//   alias    { old value: [the ones it means now] }, for old links
//   byCount  most rows first (long lists), instead of the order given
//   known    (value) => bool: whether a value from a link means anything (default: one of the options)
//
// They're in a panel that opens from the Filters button: a column beside the results, a drawer over them on a
// window narrower than 1000px, and a sheet from the bottom on a phone. It starts closed on every page; the button
// then says what's on. The button is at the left, over the panel, and nothing here ever changes the toolbar's
// height or scrolls the page: the results stay where they are.

window.Filters = (function () {
    const LONG = 12; // a list longer than this gets a box to find things in
    const FIRST = 8; // and shows this many in the column and the sheet, until asked for the rest
    const root = document.documentElement;
    const esc = (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const phone = matchMedia("(max-width: 640px)"), narrow = matchMedia("(max-width: 1279px)");
    const CHEVRON = `<svg class="fl-chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" /></svg>`;
    const ICON = `<svg class="fl-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 4.5h7M12.5 4.5h2M1.5 11.5h2M7.5 11.5h7" /><circle cx="10.5" cy="4.5" r="2" /><circle cx="5.5" cy="11.5" r="2" /></svg>`;
    const CROSS = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>`;
    let uid = 0;

    function create({ groups, rows, text = () => true, noun, onChange }) {
        const fmt = new Intl.NumberFormat("en-GB");
        const many = (n) => `${fmt.format(n)} ${n === 1 ? noun[0] : noun[1]}`;
        const chosen = new Map(groups.map((g) => [g.key, g.single ? [g.def] : []]));
        const toolbar = document.querySelector(".toolbar"), firstRow = toolbar.querySelector(".toolbar-row");
        const countEl = toolbar.querySelector(".result-count"), searchLabel = toolbar.querySelector(".search");
        // "12 of 233" goes in the search box's own corner, so it coming and going moves nothing
        searchLabel.querySelector("input").setAttribute("aria-label", searchLabel.querySelector(".sr-only").textContent);
        searchLabel.append(countEl);
        let ready = false; // the rows are in

        // ---------- the choices ----------

        const group = (key) => groups.find((g) => g.key === key);
        const get = (key) => chosen.get(key);
        const isOn = (g) => (g.single ? get(g.key)[0] !== g.def : get(g.key).length > 0);
        const passes = (g, row) => !get(g.key).length || get(g.key).some((v) => g.test(row, v));
        const offered = () => groups.filter((g) => !g.when || g.when());
        const others = (g) => groups.filter((x) => x !== g);
        const matches = (row) => groups.every((g) => passes(g, row));
        const labelOf = (g, v) => g._options?.find(([o]) => o === v)?.[1] ?? v;
        const anyOn = () => groups.some(isOn);

        // Each group's options as they are now. A choice with nothing left to match stays, so it can be taken off.
        function prepare() {
            for (const g of groups) {
                let options = g.options();
                if (g.byCount) {
                    const n = new Map(options.map(([v]) => [v, rows().filter((r) => g.test(r, v)).length]));
                    options = [...options].sort((a, b) => n.get(b[0]) - n.get(a[0])); // equal ones keep their A–Z order
                }
                g._options = options;
                const means = (v) => options.some(([o]) => o === v) || !!g.known?.(v);
                let picks = get(g.key).filter(means);
                if (g.when && !g.when()) picks = [];
                if (g.single && !picks.length) picks = [g.def];
                chosen.set(g.key, picks);
                for (const v of picks) if (!options.some(([o]) => o === v)) g._options = [...g._options, [v, g.name?.(v) ?? v]];
            }
            ready = true;
        }

        // How many rows each option would show: with what's typed and the other groups as they are
        function counts(g) {
            const rest = others(g);
            const pool = rows().filter((r) => text(r) && rest.every((x) => passes(x, r)));
            return new Map(g._options.map(([v]) => [v, pool.filter((r) => g.test(r, v)).length]));
        }

        function changed() {
            prepare(); // choosing one thing can offer or withdraw another group
            onChange(); // the page says how many are left (count), which redraws the controls
        }
        function toggle(g, value, on = !get(g.key).includes(value)) {
            chosen.set(g.key, g.look === "pair" ? (on ? [value] : []) : g.single ? [on ? value : g.def] : on ? [...get(g.key).filter((v) => v !== value), value] : get(g.key).filter((v) => v !== value));
            changed();
        }
        function clear(keys = groups.map((g) => g.key)) {
            for (const k of keys) chosen.set(k, group(k).single ? [group(k).def] : []);
            changed();
        }

        // ---------- the address: ?genre=horror,comedy ----------

        const params = [...new Set(groups.map((g) => g.param ?? g.key))];
        const pack = (v) => v.replace(/%/g, "%25").replace(/,/g, "%2C");
        const unpack = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
        function read(p) {
            for (const g of groups) {
                const values = (p.get(g.param ?? g.key) ?? "").split(",").filter((v) => v && v !== "all").map((v) => (g.fold ? unpack(v).toLowerCase() : unpack(v)));
                // the groups that share a name each take their own values
                const mine = (g.values ? values.filter((v) => g.values.includes(v)) : values).flatMap((v) => g.alias?.[v] ?? [v]);
                if (g.single) chosen.set(g.key, [p.get(g.param ?? g.key) || g.def]);
                else chosen.set(g.key, [...new Set(mine)]);
            }
        }
        function write(p) {
            for (const name of params) {
                const values = groups.filter((g) => (g.param ?? g.key) === name && isOn(g)).flatMap((g) => get(g.key));
                if (values.length) p.set(name, values.map(pack).join(","));
                else p.delete(name);
            }
        }

        // ---------- a group's options, as a checklist ----------

        // short: only the first few of a long list, with a button for the rest (the column and the sheet)
        function list(g, { short = false } = {}) {
            const el = document.createElement("div");
            el.className = "fl-group-body";
            const long = g._options.length > LONG;
            const name = `fl-${++uid}`;
            el.innerHTML = `
                ${long ? `<input type="text" class="input fl-find" inputmode="search" autocomplete="off" placeholder="Find a ${esc(g.label.toLowerCase())}" aria-label="Find a ${esc(g.label.toLowerCase())}">` : ""}
                <div class="fl-options" role="group" aria-label="${esc(g.label)}">
                    ${g._options.map(([v, l]) => `<label class="fl-option"><input type="${g.single ? "radio" : "checkbox"}" name="${name}" value="${esc(v)}"><span class="fl-name">${esc(l)}</span><span class="fl-n"></span></label>`).join("")}
                </div>
                <p class="fl-none muted" hidden>None by that name</p>
                ${long && short ? `<button type="button" class="link fl-all">Show all ${g._options.length}</button>` : ""}`;
            const options = [...el.querySelectorAll(".fl-option")];
            const find = el.querySelector(".fl-find"), all = el.querySelector(".fl-all"), none = el.querySelector(".fl-none");
            let cut = long && short;
            const trim = () => {
                const q = find?.value.trim().toLowerCase() ?? "";
                let shown = 0;
                options.forEach((o, i) => {
                    const hit = q ? o.querySelector(".fl-name").textContent.toLowerCase().includes(q) : !cut || i < FIRST || o.querySelector("input").checked;
                    o.hidden = !hit;
                    shown += hit;
                });
                none.hidden = shown > 0;
                if (all) all.hidden = !!q || !cut;
            };
            find?.addEventListener("input", trim);
            if (all) all.onclick = () => {
                cut = false;
                trim();
                options[FIRST]?.querySelector("input").focus();
            };
            el.addEventListener("change", (e) => {
                if (!e.target.matches(".fl-option input")) return;
                e.stopPropagation();
                toggle(g, e.target.value, e.target.checked);
            });
            // up and down through a checklist (radio buttons do it themselves)
            el.addEventListener("keydown", (e) => {
                if (!["ArrowDown", "ArrowUp"].includes(e.key) || (g.single && e.target !== find)) return;
                const stops = [find, ...options.filter((o) => !o.hidden).map((o) => o.querySelector("input"))].filter(Boolean);
                const next = stops[stops.indexOf(e.target) + (e.key === "ArrowDown" ? 1 : -1)];
                e.preventDefault();
                next?.focus();
            });
            el._update = () => {
                const n = counts(g);
                for (const o of options) {
                    const input = o.querySelector("input"), c = n.get(input.value) ?? 0;
                    input.checked = get(g.key).includes(input.value);
                    o.querySelector(".fl-n").textContent = fmt.format(c);
                    o.classList.toggle("is-empty", c === 0 && !input.checked);
                }
            };
            el._update();
            trim();
            return el;
        }

        // Options drawn as something other than a checklist: ticked the same way, and counted the same way
        function tiles(g) {
            const el = document.createElement("div");
            el.className = `fl-group-body fl-pair${g.look === "score" ? " fl-score" : ""}`;
            el.dataset.group = g.key;
            el.innerHTML = `<div class="fl-tiles" role="group" aria-label="${esc(g.label)}">${g._options.map(([v, l, short]) => `
                <label class="fl-tile" data-value="${esc(v)}"><input type="checkbox" value="${esc(v)}" aria-label="${esc(l)}"><span class="fl-name" aria-hidden="true">${esc(short ?? l)}</span><span class="fl-n"></span></label>`).join("")}</div>`;
            const inputs = [...el.querySelectorAll("input")];
            el.addEventListener("change", (e) => {
                e.stopPropagation();
                toggle(g, e.target.value, e.target.checked);
            });
            el.addEventListener("keydown", (e) => {
                const way = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
                if (!way) return;
                e.preventDefault();
                inputs[inputs.indexOf(e.target) + way]?.focus();
            });
            el._update = () => {
                const n = counts(g);
                for (const input of inputs) {
                    const c = n.get(input.value) ?? 0, tile = input.parentElement;
                    input.checked = get(g.key).includes(input.value);
                    tile.querySelector(".fl-n").textContent = fmt.format(c);
                    tile.classList.toggle("is-empty", c === 0 && !input.checked);
                }
            };
            el._update();
            return el;
        }
        const body = (g) => (g.look ? tiles(g) : list(g, { short: true }));

        // Every group: the pinned ones open at the top, the rest under headings to open and close
        const opened = new Set();
        function sections() {
            const el = document.createElement("div");
            el.className = "fl-sections";
            const draw = () => {
                const now = offered();
                el._shape = shapeOf(now);
                el.replaceChildren(...now.map((g) => {
                    // a single option needs no heading to open
                    if (!g.single && g._options.length === 1) {
                        const one = document.createElement("div");
                        one.className = "fl-section is-one";
                        one.append(list(g));
                        one._group = g;
                        return one;
                    }
                    if (g.pin) {
                        const open = document.createElement("section");
                        open.className = "fl-section is-pinned";
                        open.innerHTML = `<h3>${esc(g.label)}</h3>`;
                        open.append(body(g));
                        open._group = g;
                        return open;
                    }
                    const d = document.createElement("details");
                    d.className = "fl-section";
                    d.open = opened.has(g.key) || isOn(g);
                    d.innerHTML = `<summary><span>${esc(g.label)}</span><span class="fl-picked"></span>${CHEVRON}</summary>`;
                    d.append(body(g));
                    d.ontoggle = () => (d.open ? opened.add(g.key) : opened.delete(g.key));
                    d._group = g;
                    return d;
                }));
            };
            el._update = () => {
                // a group came or went (Releases: "Where it went"), or its options did
                if (el._shape !== shapeOf(offered())) {
                    const at = document.activeElement, was = el.contains(at) ? [at.closest(".fl-section")?._group.key, at.value] : null;
                    draw();
                    if (was) [...el.querySelectorAll(".fl-section")].find((d) => d._group.key === was[0])?.querySelector(`input[value="${CSS.escape(was[1] ?? "")}"]`)?.focus();
                }
                for (const d of el.children) {
                    d.lastElementChild._update();
                    const picked = d.querySelector(".fl-picked");
                    if (picked) picked.textContent = isOn(d._group) ? get(d._group.key).map((v) => labelOf(d._group, v)).join(", ") : "";
                }
            };
            draw();
            el._update();
            return el;
        }
        const shapeOf = (gs) => gs.map((g) => `${g.key}:${g._options.map(([v]) => v).join("|")}`).join("\n");

        // ---------- on smaller windows: a drawer at the side, or a sheet from the bottom ----------

        let surface = null; // { el, back, content }
        function close({ focus = true } = {}) {
            if (!surface) return;
            const { el, back } = surface;
            surface = null;
            el.remove();
            back?.remove();
            root.classList.remove("fl-locked");
            button.setAttribute("aria-expanded", "false");
            if (focus) button.focus();
        }

        const head = `<div class="fl-head"><h2>Filters</h2><button type="button" class="btn btn-icon" data-close aria-label="Close filters">${CROSS}</button></div>`;
        function open(kind) {
            const el = document.createElement("div"), content = sections();
            el.className = `fl-surface fl-${kind}`;
            el.setAttribute("role", "dialog");
            el.setAttribute("aria-label", "Filters");
            el.innerHTML = `${head}<div class="fl-scroll"></div><div class="fl-foot"><button type="button" class="btn" data-clear>Clear</button><button type="button" class="btn btn-primary" data-done></button></div>`;
            el.querySelector(".fl-scroll").append(content);
            let back = null;
            if (kind === "sheet") {
                el.setAttribute("aria-modal", "true");
                back = document.createElement("div");
                back.className = "fl-back";
                back.onclick = () => close();
                document.body.append(back);
                root.classList.add("fl-locked");
            }
            document.body.append(el);
            surface = { el, back, content };
            el.querySelector("[data-close]").onclick = () => close();
            el.querySelector("[data-done]").onclick = () => close();
            el.querySelector("[data-clear]").onclick = () => {
                clear();
                el.querySelector("[data-close]").focus();
            };
            el.onkeydown = (e) => {
                e.stopPropagation(); // the arrows are the list's, not the stage's
                if (e.key === "Escape") {
                    e.preventDefault();
                    return close();
                }
                if (e.key !== "Tab") return;
                const stops = [...el.querySelectorAll("button, input, summary")].filter((x) => x.tabIndex >= 0 && !x.disabled && x.checkVisibility());
                const first = stops[0], last = stops[stops.length - 1];
                if (kind === "sheet") {
                    if (!e.shiftKey && document.activeElement === last) e.preventDefault(), first.focus();
                    else if (e.shiftKey && document.activeElement === first) e.preventDefault(), last.focus();
                } else if (e.shiftKey && document.activeElement === first) e.preventDefault(), close();
                else if (!e.shiftKey && document.activeElement === last) close(); // and Tab carries on from the button
            };
            button.setAttribute("aria-expanded", "true");
            sync();
            el.querySelector("[data-close]").focus({ preventScroll: true });
        }
        document.addEventListener("pointerdown", (e) => {
            // the results beside the drawer are there to use; the toolbar puts it away
            if (surface && !surface.back && e.target.closest(".toolbar") && !button.contains(e.target)) close({ focus: false });
        });

        // ---------- the Filters button: the column, the drawer or the sheet ----------

        const button = document.createElement("button");
        button.type = "button";
        button.id = "filterToggle";
        button.className = "btn";
        button.setAttribute("aria-expanded", "false");
        button.onclick = () => {
            if (!narrow.matches) return dock(!docked);
            if (surface) return close();
            open(phone.matches ? "sheet" : "drawer");
        };
        const clearer = document.createElement("button");
        clearer.type = "button";
        clearer.id = "clearFilters";
        clearer.className = "btn";
        clearer.textContent = "Clear";
        clearer.setAttribute("aria-label", "Clear filters");
        clearer.onclick = () => {
            clear();
            button.focus();
        };
        const lead = document.createElement("div");
        lead.className = "fl-lead";
        lead.append(button, clearer);
        firstRow.prepend(lead);

        // the column: the height of the window, with the whole page moved over beside it (css: --filters-w)
        const column = document.createElement("aside");
        column.className = "fl-column";
        column.setAttribute("aria-label", "Filters");
        column.hidden = true;
        toolbar.after(column);
        let docked = false, columnBody = null;
        function dock(on) {
            docked = on;
            column.hidden = !on;
            columnBody = null;
            if (on && ready) {
                columnBody = sections();
                column.innerHTML = `${head}<div class="fl-scroll"></div><div class="fl-foot"><button type="button" class="btn" data-clear>Clear filters</button></div>`;
                column.querySelector(".fl-scroll").append(columnBody);
                column.querySelector("[data-close]").onclick = shut;
                column.querySelector("[data-clear]").onclick = () => {
                    clear();
                    column.querySelector("input").focus();
                };
            }
            button.setAttribute("aria-expanded", String(on));
            sync();
            holdHero();
            dispatchEvent(new Event("resize")); // the views that measure themselves
        }
        // The banner keeps its height while the column is open, so nothing under it moves: on a window where its words
        // would wrap, they're drawn smaller instead
        const hero = document.querySelector(".hero"), root = document.documentElement;
        function holdHero() {
            if (!hero) return;
            root.classList.remove("has-filters");
            hero.style.height = "";
            root.style.removeProperty("--hero-zoom");
            if (!docked) return;
            const height = hero.getBoundingClientRect().height, wide = root.clientWidth;
            root.classList.add("has-filters");
            hero.style.height = `${height}px`;
            if (wide < 1600) root.style.setProperty("--hero-zoom", (document.body.clientWidth - column.offsetWidth) / wide);
        }
        addEventListener("resize", holdHero);
        new MutationObserver(holdHero).observe(root, { attributeFilter: ["data-theme", "data-banner"] });
        function shut() {
            dock(false);
            button.focus();
        }
        column.addEventListener("keydown", (e) => {
            e.stopPropagation();
            if (e.key === "Escape") shut();
        });

        // ---------- keeping it all in step ----------

        let shown = 0, total = 0;
        function sync() {
            const words = shown === total ? "" : `${fmt.format(shown)} of ${fmt.format(total)}`;
            countEl.textContent = words;
            const on = groups.filter(isOn), n = on.length;
            const said = on.flatMap((g) => get(g.key).map((v) => labelOf(g, v)));
            // closed, on a window with room for it: what's on, by name
            button.innerHTML = `${ICON}<span class="fl-word">Filters</span>${n ? `<span class="fl-said">${esc(said.join(", "))}</span><span class="fl-badge">${said.length}</span>` : ""}`;
            button.setAttribute("aria-label", n ? `Filters: ${said.join(", ")}` : "Filters");
            button.title = said.join(", ");
            clearer.hidden = !n;
            button.classList.toggle("is-on", n > 0);
            if (columnBody) column.querySelector("[data-clear]").disabled = !n;
            if (!surface) return;
            surface.el.querySelector("[data-done]").textContent = shown ? `Show ${many(shown)}` : "Nothing matches";
            surface.el.querySelector("[data-clear]").disabled = !n;
        }
        function refresh() {
            if (!ready) return;
            surface?.content._update();
            columnBody?._update();
            sync();
        }

        // the window crossed from one size to another: each has its own way of showing the panel
        const resized = () => {
            close({ focus: false });
            if (docked) dock(false);
        };
        narrow.addEventListener("change", resized);
        phone.addEventListener("change", resized);
        sync();

        return {
            read, write, get, matches, clear, anyOn,
            isOn: (key) => isOn(group(key)),
            set(key, values) {
                chosen.set(key, values);
                prepare();
            },
            // the rows are in, or have changed
            load() {
                prepare();
                if (docked) dock(true);
                refresh();
            },
            inScope: (row) => groups.every((g) => !g.scope || passes(g, row)),
            // how many are on screen, of how many
            count(n, of) {
                shown = n;
                total = of;
                refresh();
            },
        };
    }

    return { create };
})();
