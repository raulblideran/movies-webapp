// The Watchlog (/, titles you've watched) and the Watchlist (/watchlist, to watch) share this page code.
// Every title is on one of the two (its .list, see js/lists.js); <body data-list> says which page this
// is. Admin features live in admin.js. Physical copies are releases (their own page, releases.html);
// each title lists the ones it's on.

const LIST = document.body.dataset.list === "watchlist" ? "watchlist" : "watched";
const IS_WATCHLIST = LIST === "watchlist";
let allData = [];
// the titles on the other list (the editor's duplicate check, a disc's other titles)
let otherData = [];
let filteredData = [];
// the page's sort menu marks its default
const DEFAULT_SORT = document.querySelector('#sortDropdown [aria-checked="true"]')?.dataset.sort ?? "name";
let currentSort = DEFAULT_SORT;

// ---------- the view in the URL: search, sort, filters and which view (js/views.js), so Back, a refresh or a shared
// link land on the same view, e.g. /watchlist?type=film&runtime=under-90 ----------

const VIEW_KEY = `display:${LIST === "watchlist" ? "watchlist" : "titles"}`; // each page's <head> script reads it too

(function readUrl() {
    const p = new URLSearchParams(location.search);
    const sortOption = p.get("sort") && document.querySelector(`#sortDropdown [data-sort="${CSS.escape(p.get("sort"))}"]`);
    if (sortOption) markSort(sortOption);
    if (p.get("q")) document.getElementById("searchBox").value = p.get("q");
    // the view switch remembers its choice in this browser; a link's choice wins
    if (p.get("view") in Views.LIST)
        try {
            localStorage.setItem(VIEW_KEY, p.get("view"));
        } catch {
            // storage unavailable: the stage it is
        }
})();

let urlTimer = null;
function writeUrl({ now = false } = {}) {
    clearTimeout(urlTimer);
    if (!now) return (urlTimer = setTimeout(() => writeUrl({ now: true }), 300)); // typing: once it settles
    const p = new URLSearchParams(location.search);
    const set = (k, v, fallback) => (v && v !== fallback ? p.set(k, v) : p.delete(k));
    set("q", document.getElementById("searchBox").value.trim(), "");
    set("sort", currentSort, view.get() === "grid" ? "name" : DEFAULT_SORT);
    filters.write(p);
    set("view", view.get(), "stage"); // only called once the page is loaded, so view exists
    history.replaceState(history.state, "", location.pathname + (p.size ? `?${p}` : "") + location.hash);
}

// ---------- helpers ----------

function escapeHtml(value) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

// "2020-04-15" -> "15/04/2020"
function formatDate(iso) {
    if (!iso) return "";
    const [y, m, d] = iso.split("-");
    return `${d}/${m}/${y}`;
}

function formatRating(rating) {
    return rating == null ? "" : String(rating);
}

// Detail rows shown on cards and in the modal, in the original sheet's column order and labels.
function detailFields(row) {
    if (row.list === "watchlist")
        return [
            ["Added", formatDate(row.watchlistAddedOn)],
            ["Seasons", row.seasons != null ? String(row.seasons) : ""],
            ["Episodes", row.episodesTotal != null ? String(row.episodesTotal) : ""],
            ["Genre", row.genres.join("/")],
            ["Comments", row.comments || ""],
            ["Price (£)", Shelf.titleShare(row) != null ? Shelf.titleShare(row).toFixed(2) : ""],
        ].filter(([, v]) => v !== "");
    return [
        ["First watch", formatDate(row.firstWatch)],
        ["Latest watch", row.latestWatch !== row.firstWatch ? formatDate(row.latestWatch) : ""],
        ["Seasons", row.seasons != null ? String(row.seasons) : ""],
        ["Episodes", row.episodesTotal != null ? String(row.episodesTotal) : ""],
        ["Genre", row.genres.join("/")],
        ["Comments", row.comments || ""],
        ["Price (£)", Shelf.titleShare(row) != null ? Shelf.titleShare(row).toFixed(2) : ""],
    ].filter(([, v]) => v !== "");
}

function searchTextFor(row) {
    return [
        row.name,
        row.type,
        row.genres.join(" "),
        row.watchedInCinema ? "cinema" : "",
        row.releases.map((r) => `${r.name} ${Shelf.label(r)}`).join(" "),
        row.comments,
        formatRating(row.rating),
        formatDate(row.firstWatch),
        formatDate(row.latestWatch),
        formatDate(row.watchlistAddedOn),
        row.releaseYear,
        ...(row.directors ?? []),
        ...(row.cast ?? []),
        ...(row.tags ?? []).map((t) => `#${t} ${t}`),
        ...(row.watches ?? []).map((w) => w.notes),
        TitleModal.languageName(row.originalLanguage),
    ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
}

// ---------- notifications / UI toggles ----------

function showError(message) {
    const errorEl = document.getElementById("error");
    errorEl.textContent = message;
    errorEl.classList.remove("hidden");
    clearTimeout(errorEl._timer);
    errorEl._timer = setTimeout(() => errorEl.classList.add("hidden"), 8000);
}

// action: optional { label, run }, a button on the toast (e.g. Undo), which then stays up longer
function showSuccess(message, action) {
    const successEl = document.getElementById("success");
    successEl.textContent = message;
    if (action) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "toast-action";
        button.textContent = action.label;
        button.onclick = () => {
            successEl.classList.add("hidden");
            action.run();
        };
        successEl.append(" ", button);
    }
    successEl.classList.remove("hidden");
    clearTimeout(successEl._timer);
    successEl._timer = setTimeout(() => successEl.classList.add("hidden"), action ? 8000 : 3000);
}

function showLoading(show) {
    const overlay = document.getElementById("loadingOverlay");
    overlay.classList.toggle("hidden", !show);
}

// ---------- data loading ----------

async function loadTitles({ quiet = false } = {}) {
    if (!quiet) showLoading(true);
    try {
        const everything = await Lists.loadAll();
        allData = everything.filter((r) => r.list === LIST);
        otherData = everything.filter((r) => r.list !== LIST);
        for (const row of allData) row._search = searchTextFor(row);
        window.TitleEditor?.refreshReleases((id) => everything.find((r) => r.id === id));

        displayStats();
        filters.load();
        applyFilters();
        return true;
    } catch (error) {
        showError(`Error loading the ${Lists[LIST].name.toLowerCase()}: ${error.message}`);
        return false;
    } finally {
        showLoading(false);
    }
}

// "/?title=12" opens that title (the full-page editor lands here after saving).
window.addEventListener("DOMContentLoaded", async () => {
    if (!(await loadTitles())) return;
    const params = new URLSearchParams(location.search);
    const id = Number(params.get("title"));
    if (!id) return;
    params.delete("title");
    history.replaceState(null, "", location.pathname + (params.size ? `?${params}` : "") + location.hash);
    const row = allData.find((r) => r.id === id);
    if (row) {
        showInView(row);
        openModal(row);
    } else {
        // on the other list (an old link, or one from a release): go there instead
        const there = otherData.find((r) => r.id === id);
        if (there) location.replace(Lists.link(there));
    }
});

// ---------- stats & filters ----------

function displayStats() {
    const statsEl = document.getElementById("stats");
    const totalCount = allData.length;
    const films = allData.filter((r) => r.type === "Film").length;
    const series = allData.filter((r) => r.type === "Series").length;
    if (IS_WATCHLIST) {
        const today = TitleModal.todayIso();
        const thisMonth = allData.filter((r) => r.watchlistAddedOn?.slice(0, 7) === today.slice(0, 7)).length;
        const oldest = allData.reduce((min, r) => (r.watchlistAddedOn && (!min || r.watchlistAddedOn < min) ? r.watchlistAddedOn : min), null);
        const stats = [
            [totalCount, "to watch"],
            [films, films === 1 ? "film" : "films"],
            [series, "series"],
            [thisMonth, "added this month"],
            [oldest ? TitleModal.waitText(oldest).replace("today", "0 days") : "-", "longest wait"],
        ];
        statsEl.innerHTML = stats.map(([value, label]) => `<div class="stat"><dt>${label}</dt><dd>${value}</dd></div>`).join("");
        return;
    }
    const rated = allData.filter((r) => r.rating != null);
    const avgRating = rated.length
        ? (rated.reduce((sum, r) => sum + r.rating, 0) / rated.length).toFixed(1)
        : "-";
    const withBogdan = allData.filter((r) => r.withBogdan).length;

    const stats = [
        [totalCount, totalCount === 1 ? "title" : "titles"],
        [films, films === 1 ? "film" : "films"],
        [series, "series"],
        [avgRating, "avg rating"],
        [withBogdan, "with Bogdan"],
    ];
    statsEl.innerHTML = stats
        .map(([value, label]) => `<div class="stat"><dt>${label}</dt><dd>${value}</dd></div>`)
        .join("");
}

// Unique values across rows, case-insensitive, keeping the first spelling seen.
function uniqueValues(getList) {
    const map = new Map();
    for (const row of allData) {
        for (const v of getList(row)) {
            const key = v.toLowerCase();
            if (!map.has(key)) map.set(key, v);
        }
    }
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]));
}

// Length bands (a series by its episode length). Titles without a runtime only show with no length chosen.
const RUNTIMES = [
    ["under-90", "Under 1h30", (m) => m < 90],
    ["90-120", "1h30–2h", (m) => m >= 90 && m <= 120],
    ["120-150", "2h–2h30", (m) => m > 120 && m <= 150],
    ["over-150", "Over 2h30", (m) => m > 150],
];

// Release decades. Titles without a release year only show with no decade chosen.
const DECADES = [
    ...[2020, 2010, 2000, 1990, 1980].map((d) => [`${d}s`, `${d}s`, (y) => y >= d && y < d + 10]),
    ["older", "Before 1980", (y) => y < 1980],
];

// How many times you've watched them: an option for each count your titles have, and "More than once/twice"
// for those counts together, when that's more than a single option already shows.
function watchCountOptions() {
    const times = [...new Set(allData.map((r) => r.watchCount || 0))].sort((a, b) => a - b);
    const moreThan = [
        ["over1", "More than once"],
        ["over2", "More than twice"],
    ].filter((_, i) => times.filter((t) => t > i + 1).length > 1);
    return [...moreThan, ...times.map((n) => [String(n), watchCountName(n)])];
}
const watchCountName = (n) => (n === 0 ? "Not seen" : n === 1 ? "Once" : n === 2 ? "Twice" : `${n}×`);

// What you rated them. 11 is off the scale: the all-time favourites. Titles with no rating only show with none chosen.
const RATINGS = [
    ["<7", "Rated under 7", (r) => r < 7, "<7"],
    ["7-8", "Rated 7", (r) => r >= 7 && r < 8, "7"],
    ["8-9", "Rated 8", (r) => r >= 8 && r < 9, "8"],
    ["9", "Rated 9", (r) => r >= 9 && r < 10, "9"],
    ["10", "Rated 10", (r) => r === 10, "10"],
    ["11", "Rated 11, the favourites", (r) => r > 10, "11"],
];

// A group made of bands: [value, label, test]
const band = (bands, of) => ({
    options: () => bands.map(([v, l, , short]) => [v, l, short]),
    test: (row, value) => of(row) != null && bands.find(([v]) => v === value)[2](of(row)),
});
// A yes-or-no group, under the "special" name in the address that these four always had
const special = (key, label, options, more = {}) => ({
    key,
    label,
    param: "special",
    look: options.length === 2 ? "pair" : undefined,
    ...more,
    values: options.map(([v]) => v),
    options: () => options.map(([v, l, , short]) => [v, l, short]),
    test: (row, value) => options.find(([v]) => v === value)[2](row),
});

const FILTER_GROUPS = {
    genre: { key: "genre", label: "Genre", byCount: true, options: () => uniqueValues((r) => r.genres), test: (r, v) => r.genres.some((g) => g.toLowerCase() === v) },
    released: {
        key: "released",
        param: "out",
        label: "Out yet?",
        look: "pair",
        pin: true,
        options: () => [["released", "Out now"], ["unreleased", "Not out yet"]],
        test: (r, v) => Lists.isReleased(r) === (v === "released"),
    },
    runtime: { key: "runtime", label: "Length", ...band(RUNTIMES, (r) => r.runtime || null) },
    decade: {
        key: "decade",
        label: "Released",
        ...band(DECADES, (r) => r.releaseYear || null),
        // only the decades this list has titles from (and one from a link)
        options: () => DECADES.filter(([, , test]) => allData.some((r) => r.releaseYear && test(r.releaseYear))).map(([v, l]) => [v, l]),
        known: (v) => DECADES.some(([d]) => d === v),
    },
    rating: { key: "rating", label: "Your rating", pin: true, look: "score", alias: { "9-10": ["9", "10"] }, ...band(RATINGS, (r) => r.rating) },
    bogdan: special("bogdan", "Bogdan", [
        ["watched w/ bogdan", "With Bogdan", (r) => r.withBogdan, "With"],
        ["not w/ bogdan", "Without Bogdan", (r) => !r.withBogdan, "Without"],
    ], { pin: true }),
    cinema: special("cinema", "Seen in the cinema", [
        ["seen in cinema", "Seen in the cinema", (r) => r.watchedInCinema, "Yes"],
        ["not in cinema", "Not in the cinema", (r) => !r.watchedInCinema, "No"],
    ], { pin: true }),
    shelf: special("shelf", "On the shelf", [
        [IS_WATCHLIST ? "on the shelf" : "physical copy", "On the shelf", (r) => r.releases.length > 0, "Yes"],
        ["not on the shelf", "Not on the shelf", (r) => !r.releases.length, "No"],
    ], { pin: true }),
    seen: special("seen", "Seen before", [
        ["seen before", "Seen before", (r) => r.watchCount > 0, "Yes"],
        ["not seen before", "Not seen yet", (r) => !r.watchCount, "No"],
    ], { pin: true }),
    rewatch: special("rewatch", "Rewatch", [["high rewatch", "High rewatch", (r) => (r.rewatchPotential ?? 0) >= 9]]),
    format: { key: "format", label: "Format", options: () => uniqueValues((r) => r.releases.map(Shelf.label)), test: (r, v) => r.releases.some((x) => Shelf.label(x).toLowerCase() === v) },
    watches: {
        key: "watches",
        label: "Times watched",
        options: watchCountOptions,
        known: (v) => /^(\d+|over[12])$/.test(v),
        name: (v) => (v === "over1" ? "More than once" : v === "over2" ? "More than twice" : watchCountName(Number(v))),
        test: (r, v) => (v.startsWith("over") ? r.watchCount > Number(v.slice(4)) : (r.watchCount || 0) === Number(v)),
        when: () => new Set(allData.map((r) => r.watchCount || 0)).size > 1,
    },
    type: { key: "type", label: "Type", look: "pair", pin: true, options: () => [["film", "Films"], ["series", "Series"]], test: (r, v) => r.type.toLowerCase() === v },
    language: {
        key: "language",
        param: "lang",
        label: "Language",
        byCount: true,
        options: () => uniqueValues((r) => [r.originalLanguage].filter(Boolean)).map(([v]) => [v, TitleModal.languageName(v)]),
        test: (r, v) => r.originalLanguage === v,
        when: () => new Set(allData.map((r) => r.originalLanguage).filter(Boolean)).size > 1,
    },
    tag: {
        key: "tag",
        label: "Your tags",
        options: () => uniqueValues((r) => r.tags ?? []).map(([v, l]) => [v, `#${l}`]),
        test: (r, v) => (r.tags ?? []).some((t) => t.toLowerCase() === v),
        when: () => allData.some((r) => r.tags?.length),
    },
};

// In the order the panel shows them
const filters = Filters.create({
    groups: (IS_WATCHLIST
        ? ["released", "seen", "shelf", "type", "genre", "runtime", "decade", "language", "tag"]
        : ["rating", "bogdan", "cinema", "shelf", "type", "genre", "runtime", "decade", "format", "watches", "language", "tag", "rewatch"]
    ).map((key) => ({ ...FILTER_GROUPS[key], fold: true })), // links have always worked in any case
    rows: () => allData,
    text: (row) => matchesSearch(row),
    noun: ["title", "titles"],
    onChange() {
        applyFilters();
        writeUrl({ now: true });
    },
});
filters.read(new URLSearchParams(location.search));

function applyFilters() {
    filteredData = allData.filter(filters.matches);
    sortCards();
}

function matchesSearch(row) {
    const q = document.getElementById("searchBox").value.toLowerCase().trim();
    return !q || row._search.includes(q);
}

function filterCards() {
    if (allData.length) writeUrl();
    const filtered = filteredData.filter(matchesSearch);
    displayCards(filtered);
    filters.count(filtered.length, allData.length);
}

// ---------- sorting ----------

function setSortMenu(open) {
    document.getElementById("sortDropdown").classList.toggle("hidden", !open);
    document.getElementById("sortButton").setAttribute("aria-expanded", String(open));
}

function toggleSortDropdown() {
    setSortMenu(document.getElementById("sortDropdown").classList.contains("hidden"));
}

function markSort(element) {
    currentSort = element.dataset.sort;
    document.getElementById("sortButtonText").textContent = element.textContent;
    document
        .querySelectorAll("#sortDropdown [data-sort]")
        .forEach((opt) => opt.setAttribute("aria-checked", String(opt === element)));
}

function selectSort(element) {
    markSort(element);
    setSortMenu(false);
    Stage.reset(); // a new order starts from its first title
    Views.reset();
    sortCards();
    writeUrl({ now: true });
}

document.querySelectorAll("#sortDropdown [data-sort]").forEach((opt) => {
    opt.onclick = () => selectSort(opt);
});

function sortCards() {
    filteredData.sort((a, b) => {
        switch (currentSort) {
            case "name":
                return a.name.localeCompare(b.name);
            case "rating-desc":
                return (b.rating ?? 0) - (a.rating ?? 0);
            case "rating-asc":
                return (a.rating ?? 0) - (b.rating ?? 0);
            case "watch-count":
                return (b.watchCount || 0) - (a.watchCount || 0);
            case "date-latest":
                return (b.latestWatch || "").localeCompare(a.latestWatch || "");
            case "date-first":
                return (b.firstWatch || "").localeCompare(a.firstWatch || "");
            case "added-desc":
                return (b.watchlistAddedOn || "").localeCompare(a.watchlistAddedOn || "") || b.id - a.id;
            case "added-asc":
                return (a.watchlistAddedOn || "").localeCompare(b.watchlistAddedOn || "") || a.id - b.id;
            case "year-desc":
                return (b.releaseYear ?? 0) - (a.releaseYear ?? 0) || a.name.localeCompare(b.name);
            case "year-asc":
                return (a.releaseYear ?? 9999) - (b.releaseYear ?? 9999) || a.name.localeCompare(b.name);
            case "runtime-asc":
                return (a.runtime ?? 99999) - (b.runtime ?? 99999) || a.name.localeCompare(b.name);
            case "runtime-desc":
                return (b.runtime ?? -1) - (a.runtime ?? -1) || a.name.localeCompare(b.name);
            default:
                return 0;
        }
    });

    filterCards();
}

document.addEventListener("click", function (event) {
    const dropdown = document.getElementById("sortDropdown");
    const button = document.getElementById("sortButton");
    if (dropdown && button && !button.contains(event.target) && !dropdown.contains(event.target)) {
        setSortMenu(false);
    }
});

// ---------- cards ----------

const ratingHtml = (row, large = false) => TitleModal.ratingHtml(row, large);

function tagsHtml(row, { formats = false } = {}) {
    const tags = [`<span class="tag tag-${row.type === "Film" ? "film" : "series"}">${escapeHtml(row.type)}</span>`];
    // on the watchlist with watches already: waiting to be watched again
    if (row.list === "watchlist" && row.watchCount > 0) tags.push(`<span class="tag tag-rewatch">Rewatch</span>`);
    if (row.withBogdan) tags.push(`<span class="tag tag-bogdan">With Bogdan</span>`);
    if (row.watchedInCinema) tags.push(`<span class="tag tag-cinema">In cinema</span>`);
    if (formats) for (const r of row.releases) tags.push(Shelf.formatTag(r) + Shelf.editionTag(r));
    else if (row.releases.length > 0) tags.push(`<span class="tag tag-physical">On the shelf</span>`);
    if ((row.rewatchPotential ?? 0) >= 9) tags.push(`<span class="tag tag-rewatch">High rewatch</span>`);
    return tags.join("");
}

function factsHtml(row, { skip = [] } = {}) {
    return detailFields(row)
        .filter(([label]) => !skip.includes(label))
        .map(([label, value]) => {
            if (label === "Comments") return `<dt class="sr-only">${label}</dt><dd class="wide">${escapeHtml(value)}</dd>`;
            const shown =
                label === "Watch count" && row.watchCount >= 10
                    ? `<span class="milestone">${escapeHtml(value)}</span>`
                    : escapeHtml(value);
            return `<dt>${label}</dt><dd>${shown}</dd>`;
        })
        .join("");
}

// The cards currently on screen, in order: the title modal's previous/next step through these.
let shownRows = [];

// Visitors can switch the grid for a sortable table (js/shelf.js).
let tableSort = IS_WATCHLIST ? { key: "added", dir: "desc" } : { key: "name", dir: "asc" };
const watchlistColumns = [
    { key: "name", label: "Name", value: (r) => r.name },
    { key: "type", label: "Type", value: (r) => r.type },
    { key: "year", label: "Year", value: (r) => r.releaseYear, num: true },
    { key: "out", label: "Release (UK)", value: (r) => Lists.releaseOf(r)?.date ?? null, html: (r) => {
        const rel = Lists.releaseOf(r);
        return rel ? `${escapeHtml(Lists.dateText(rel.date))}${rel.uk ? "" : ` <span class="faint">(not UK)</span>`}` : `<span class="faint">TBA</span>`;
    } },
    { key: "runtime", label: "Runtime", value: (r) => r.runtime, html: (r) => escapeHtml(TitleModal.runtimeText(r).replace(" episodes", "/ep")), num: true },
    { key: "added", label: "Added", value: (r) => r.watchlistAddedOn, html: (r) => escapeHtml(formatDate(r.watchlistAddedOn)) },
    { key: "genres", label: "Genres", value: (r) => r.genres.join(", "), wrap: true },
    { key: "seen", label: "Seen", value: (r) => r.watchCount || null, num: true },
    { key: "releases", label: "On the shelf", value: (r) => r.releases.map(Shelf.label).join(", "), wrap: true },
];
const titleColumns = [
    { key: "name", label: "Name", value: (r) => r.name },
    { key: "type", label: "Type", value: (r) => r.type },
    { key: "year", label: "Year", value: (r) => r.releaseYear, num: true },
    { key: "runtime", label: "Runtime", value: (r) => r.runtime, html: (r) => escapeHtml(TitleModal.runtimeText(r).replace(" episodes", "/ep")), num: true },
    { key: "rating", label: "Rating", value: (r) => r.rating, num: true },
    { key: "watches", label: "Watches", value: (r) => r.watchCount, num: true },
    { key: "first", label: "First watch", value: (r) => r.firstWatch, html: (r) => escapeHtml(formatDate(r.firstWatch)) },
    { key: "latest", label: "Latest watch", value: (r) => r.latestWatch, html: (r) => escapeHtml(formatDate(r.latestWatch)) },
    { key: "genres", label: "Genres", value: (r) => r.genres.join(", "), wrap: true },
    { key: "releases", label: "On the shelf", value: (r) => r.releases.map(Shelf.label).join(", "), wrap: true },
    { key: "paid", label: "Paid", value: (r) => Shelf.titleShare(r), html: (r) => Shelf.money(Shelf.titleShare(r)), num: true },
    { key: "bogdan", label: "Bogdan", value: (r) => (r.withBogdan ? "Yes" : "") },
    { key: "cinema", label: "Cinema", value: (r) => (r.watchedInCinema ? "Yes" : "") },
    { key: "rewatch", label: "Rewatch", value: (r) => r.rewatchPotential, num: true },
];
const view = Shelf.viewToggle(document.getElementById("viewToggle"), (v) => { sortForView(v); sortCards(); }, {
    key: VIEW_KEY,
    views: Views.options("stage"),
});

// Covers go by name, whatever the sort was; leaving them brings that back, unless another was picked meanwhile
let lastView = view.get(), sortBeforeCovers = DEFAULT_SORT;
function sortForView(v) {
    const was = lastView;
    lastView = v;
    if (v === was || (v !== "grid" && was !== "grid")) return;
    if (v === "grid") sortBeforeCovers = currentSort;
    else if (currentSort !== "name") return;
    markSort(document.querySelector(`#sortDropdown [data-sort="${v === "grid" ? "name" : sortBeforeCovers}"]`));
    Stage.reset();
    Views.reset();
}
if (lastView === "grid" && !new URLSearchParams(location.search).get("sort")) markSort(document.querySelector('#sortDropdown [data-sort="name"]'));

// Bring a title into view behind its popup: onto the stage, or scrolled to in the other views.
function showInView(row) {
    if (view.get() === "stage") Stage.select(row.id);
    else if (Views.has(view.get())) Views.select(row.id);
    else if (view.get() === "grid") document.getElementById("cardsGrid").children[shownRows.indexOf(row)]?.scrollIntoView({ block: "center" });
}

// The watchlist's release line: "UK release 23 Dec 2026 · in 6 weeks". Without a UK date, TMDB's own date
// (usually the US one), flagged as such; with no date at all, "Release date not announced".
function releaseLine(row) {
    const r = Lists.releaseOf(row);
    if (!r) return `<p class="card-when is-tba">Release date not announced</p>`;
    const future = !Lists.isReleased(row);
    const label = r.uk ? "UK release" : future ? "Out" : row.type === "Series" ? "First aired" : "Released";
    return `<p class="card-when${future ? " is-upcoming" : ""}">${label} <time datetime="${r.date}">${Lists.dateText(r.date)}</time>${
        future ? ` · ${Lists.untilText(r.date)}${r.uk ? "" : ` <span class="faint">· no UK date yet</span>`}` : ""}</p>`;
}

// On the stage, under a watchlist title: its release and how long it has been waiting
function waitingHtml(row) {
    const wait = row.watchlistAddedOn ? TitleModal.waitText(row.watchlistAddedOn) : "";
    return `${releaseLine(row)}${wait ? `<p class="stage-by">${wait === "today" ? "Added to your watchlist today" : `On your watchlist for ${wait}`}</p>` : ""}`;
}

function displayCards(data) {
    const grid = document.getElementById("cardsGrid");
    shownRows = data;
    const v = view.get();
    Views.setBanner(v);
    const own = data.length > 0 && v !== "grid" && v !== "table"; // drawn by stage.js or views.js
    grid.classList.toggle("is-view", own);
    if (own) {
        grid.classList.remove("is-table");
        if (v !== "stage") Views.render(v, grid, data, { sort: currentSort, onOpen: (row) => openModal(row) });
        else Stage.render(grid, data, { sort: currentSort, onOpen: (row) => openModal(row), extraHtml: IS_WATCHLIST ? waitingHtml : null });
        return;
    }
    grid.innerHTML = "";
    grid.classList.toggle("is-table", view.get() === "table" && data.length > 0);

    if (view.get() === "table" && data.length > 0) {
        // the modal's previous/next follow the table's order
        shownRows = Shelf.renderTable(grid, {
            rows: data,
            columns: IS_WATCHLIST ? watchlistColumns : titleColumns,
            sort: tableSort,
            caption: IS_WATCHLIST ? "Watchlist" : "Titles",
            onSort: (s) => {
                tableSort = s;
                displayCards(data);
            },
            onRow: (row) => openModal(row),
        });
        return;
    }

    if (data.length === 0) {
        grid.innerHTML = allData.length
            ? `<div class="empty"><h2>Nothing matches</h2><p class="muted">Try a shorter search or clear some filters.</p>${filters.anyOn() ? `<button type="button" class="btn" onclick="filters.clear()">Clear filters</button>` : ""}</div>`
            : IS_WATCHLIST
              ? `<div class="empty"><h2>Nothing on your watchlist</h2><p class="muted">Add the films and series you want to watch, and mark them as watched from here.</p></div>`
              : "";
        return;
    }

    const fragment = document.createDocumentFragment();
    for (const row of data) {
        const card = document.createElement("button");
        card.type = "button";
        card.className = "card";
        card.onclick = () => openModal(row);

        const poster = row.posterUrl
            ? `<img src="${escapeHtml(row.posterUrl)}" loading="lazy" alt="" />`
            : `<div class="no-poster">${escapeHtml(row.name)}</div>`;

        card.innerHTML = `
            <div class="card-art"><div class="card-poster">${poster}</div>${ratingHtml(row)}</div>
            <div class="card-body">
                <h3 class="card-title">${escapeHtml(row.name)}${row.releaseYear ? ` <span class="card-year">${row.releaseYear}</span>` : ""}</h3>
                ${IS_WATCHLIST ? releaseLine(row) : ""}
                <div class="tags">${tagsHtml(row)}</div>
                ${WatchDialog.pipsHtml(row)}
                <dl class="facts">${factsHtml(row, { skip: ["Genre", "Price (£)"] })}</dl>
            </div>`;
        fragment.appendChild(card);
    }
    grid.appendChild(fragment);
}

// ---------- the title popup (js/title-modal.js) ----------

function openModal(row) {
    return TitleModal.open(row);
}

function closeModal() {
    TitleModal.close();
}

TitleModal.configure({
    rows: () => shownRows,
    // keep the grid behind in step, so closing lands on the title you ended up on
    onStep: (i) => showInView(shownRows[i]),
    showRelease: (id) => showRelease(id),
    onOpened: (row) => window.Admin?.onModalOpened(row),
    lookup: (type, id) => everyTitle().find((r) => r.tmdbId === id && r.tmdbMediaType === type),
    addToWatchlist: (parts) => addToWatchlist(parts),
    // a watch added, changed or deleted in the popup: the cards and filters as they are now
    onTitleChanged: () => loadTitles({ quiet: true }),
    lookupTitle: (id) => everyTitle().find((r) => r.id === id),
});

// A franchise's missing films, from the popup: each one's TMDB details, onto the watchlist.
async function addToWatchlist(parts) {
    const vocab = [...new Set(everyTitle().flatMap((r) => r.genres))];
    const added = [];
    for (const p of parts) {
        try {
            const d = await Auth.api("GET", `/api/tmdb/details?link=movie/${p.id}`);
            await Auth.api("POST", "/api/titles", {
                name: d.title, type: d.type, list: "Watchlist", watchCount: 0, releaseYear: d.year,
                genres: TitleEditor.mapGenres(d.genres, d.isAnime, vocab), seasons: d.seasons, episodesTotal: d.episodes,
                tmdbId: d.id, tmdbMediaType: d.mediaType, posterPath: d.posterPath,
            });
            added.push(d.title);
        } catch (e) {
            showError(`Couldn't add ${p.title}: ${e.message}`);
        }
    }
    await loadTitles({ quiet: true });
    if (added.length) showSuccess(added.length === 1 ? `Added ${added[0]} to your watchlist` : `Added ${added.length} films to your watchlist`);
    const shown = TitleModal.current();
    const fresh = shown && everyTitle().find((r) => r.id === shown.id);
    if (fresh) TitleModal.open(fresh);
}

// ---------- a release, over the title popup (js/release-dialogs.js) ----------

const releaseCache = new Map();

async function fetchRelease(id) {
    const resp = await fetch(`/api/releases/${id}`, { cache: "no-store" });
    if (!resp.ok) return null;
    const r = await resp.json();
    releaseCache.set(id, r);
    return r;
}

const everyTitle = () => [...allData, ...otherData];

const releaseCtx = {
    titles: () => new Map(everyTitle().map((t) => [t.id, t])),
    find: (id) => releaseCache.get(id),
    // after an edit or delete: refresh the collection and the title popup underneath
    async onChanged(saved) {
        await loadTitles({ quiet: true });
        const shown = TitleModal.current();
        const row = shown && everyTitle().find((r) => r.id === shown.id);
        if (row) openModal(row);
        return saved ? fetchRelease(saved.id) : null;
    },
    // a title on the release opens over it; the release stays open underneath
    openTitle(id) {
        const row = everyTitle().find((r) => r.id === id);
        if (row) TitleModal.open(row, { front: true });
    },
};

async function showRelease(id) {
    const r = await fetchRelease(id);
    if (r) ReleaseDialogs.open(r, releaseCtx);
    else showError("Couldn't load that release.");
}

// "Add a release" with the title already picked, over the title's editor
const addRelease = (titleId) => ReleaseDialogs.edit(null, [titleId], releaseCtx);

// Used by admin.js
window.App = {
    list: LIST,
    reload: () => loadTitles({ quiet: true }),
    getAll: () => allData,
    getOther: () => otherData,
    // what's on screen, in order (search and filters applied): Pick for me picks from these
    getShown: () => shownRows,
    // films from TMDB ([{ id, title }]) onto the watchlist (Coming soon, franchise progress)
    addToWatchlist: (parts) => addToWatchlist(parts),
    openModal,
    closeModal,
    showRelease,
    addRelease,
    showError,
    showSuccess,
    escapeHtml,
};
