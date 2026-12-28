# What's new on the Watchlog

Changes to [movies.raulblideran.uk](https://movies.raulblideran.uk) from 27 October to 28 December 2026, newest first.

## Monday 28 December: offline, scan a disc, share a ticket

- **The installed app works with no signal**: it saves the whole collection to the phone when you open it (about 28 MB the first time), with every cover, your releases, and CeX's last stock and prices.
- **On a weak signal** it shows the saved copy after 4 seconds instead of waiting.
- **The account menu says when it was last saved**, with **Update now** for just before you leave. With no connection, the person icon becomes a crossed-out signal.
- **Offline is for reading**: adding, editing and signing in need a connection.
- **The top of the page is one line on phones**: the theme is a circle in its colours, and the account links are in a menu behind the person icon.
- **Scan, on Releases**: point the phone at a disc's barcode in a shop to see if you own it (or used to), what you paid and CeX's last recorded price. Or type the number, or use a photo of it.
- **It works with no signal** in the installed app, with CeX's last recorded price.
- **Every release can have its own barcode**, for discs with no CeX link: scan it or type it in the release's form.
- **A barcode it doesn't know** may be another edition of a film you have, so it offers a search by name.
- **Share, in the title popup**: the film's ticket as a picture the size of a phone story, in the theme you're using, with the poster, your rating and when you last saw it. Send it from a phone, save it, or copy the film's link. It never shows prices, comments or notes.
- **An 11 is a golden ticket.**
- **Links to a film show a preview** in chat apps: its name, your rating and its artwork.

## Sunday 27 December: bars between the years

- **A bar in the Stage's row of covers** marks where the next year starts, with the year at its top. It follows the sort: letters by name, scores by rating, and so on for decades, lengths, prices and formats.

## Saturday 26 December: new filters, backgrounds and a Shadow theme

- **The filters are a panel at the side**, opened from the Filters button and closed until then. On a PC it's the full height of the window and the page moves over beside it. The old ones opened over the films and could be taller than the window. On a phone it's a sheet from the bottom.
- **Your rating** is always there at the top, a button for each score. The 11s have their own, and titles with no rating no longer count as "under 7".
- **With or without Bogdan**, **seen in the cinema or not**, **on the shelf or not**, and **films or series** are always there under it. On the Watchlist, it's **seen before**, **on the shelf** and **films or series**. The other filters open when you need them.
- **Pick several at once**: Horror and Comedy shows both. Different filters still narrow each other.
- **Every option says how many titles you'd get**, and the button names what's on, with Clear beside it.
- **"Special" is gone**: Bogdan, cinema, on the shelf and high rewatch are filters of their own, so they can be combined.
- **Every theme has a proper background**: soft folds of light in its own colours, like GTA VI's.
- **A Shadow theme**, next to Sonic: black, red and gold.
- **Back to the Future and Terrifier** lost their boxes, thick frames and pale top bar. The banner now fades into the page and always shows a face or the DeLorean.
- **The Synthwave theme is gone.** Anyone who had it gets Picture house.
- **Covers are sorted by name**: switching to them changes the sort, and leaving them changes it back.
- **The table is for everyone**, not only admins.
- **The table fits the window**: it has the slim banner on every screen, and the rows scroll inside it with the headings in view.
- **The banner over Covers** is as slim as on the Stage on a 1080p screen, and still tall on a bigger one.
- **The left and right arrow keys** move through the films on the Stage.
- **Drag the row of covers with the mouse**: hold it and it follows, as on a phone. The mouse wheel moves it too.
- **Watchlist, Releases and Watches** have the same panel. On Releases, the format and the edition are always there. On Stats, the filters are one line that stays in view.

## Sunday 1 November: every watch counts

Commit `cf3c99b`

- **Every viewing is its own record.** Each watch has a date (or "date unknown"), notes, and whether it was at the cinema or with Bogdan. A rewatch no longer overwrites the earlier date.
- **The old data moved over without guessing.** The first and latest watches kept their dates, and the rest became "date unknown", to fill in later. That made 388 watches.
- **Watch history in the title popup**, with Bogdan's watches in purple. Signed in, you can click a watch to change or delete it, or add a new one.
- **"Watched again"** opens a dialog dated today (add Bogdan, the cinema or a note), with Undo afterwards.
- **The edit form** lists every watch, instead of the first/latest/count fields.
- **The Watches page** (`/watches`, for editors): every watch in one table, to filter by title, year, Bogdan, cinema or notes, fix dates, or delete.
- **A dot per watch on every card**: hollow when the date isn't known, purple with Bogdan.
- **Person pages** (`/people/…`): names in the credits are links. Each page shows the person's films in the collection with ratings and watches, what they have coming out, and their best-known work not seen yet.
- **You vs the crowd**: TMDB users' score sits next to your rating, plus a Stats section on the biggest disagreements. On average I rate 1.8 points above TMDB.
- **Coming soon** on the Watchlist: the next films in franchises already started, and new films from the directors watched most, e.g. Shrek 5, A Quiet Place Part III, Gremlins 3.
- **Language and country** for each title, as filters and a Stats section: 10 languages and 17 countries so far.
- **Your own tags** (e.g. #Christmas): a filter, and links in the popup.
- **A yearly goal** on Stats, with progress and pace.
- **Watches per year** chart (first watches vs rewatches). Year in review now counts real watches.
- **Filters:**
  - sort by release year
  - filter by decade, language, tags, and times watched (one option per count in the collection)
  - a "Clear filters" button
- **Bigger posters in the popup on a computer.** The popup is never taller than the poster, and long text scrolls inside its column.
- **Behind the scenes:**
  - a tool to fill in missing release years (and matching posters) from TMDB
  - the database change was rehearsed on a copy of the live data before going out

## Saturday 31 October: the Watchlist arrives

Commits `ffa8db1` `73968e2` `d841ad8` `09b4342` `dcdefa0` `e0ecc9e` `b67a4d5` `fc6791c` `7f21b6f`

- **Watchlist page** for things still to watch. "Mark as watched" moves a title to the Watchlog and keeps its discs and history.
- **TMDB details on every title**: runtime, synopsis, trailer, directors and cast, refreshed automatically.
- **People on Stats**: the most-watched directors and actors.
- **Franchise progress** in the popup (e.g. "3 of 3 watched"), with missing films one click from the watchlist.
- **Pick for me**: a strip of posters spins and lands on something to watch.
- **Year in review**: a Stats tab summing up any year (new titles, rewatches, screen time, average rating, favourites, watchlist), each against the year before.
- **Shareable views**: search, sort and filters stay in the link.
- **No lost edits**: closing a form with unsaved changes asks first.
- **Themed confirmation dialogs** instead of the browser's own pop-ups.
- **Filter by length**, and sort shortest or longest first.

## Tuesday 27 October: cinema nights

Commits `0751fe6` `b3312f1` `522c03b` `8e5eee8` `f0dc014`

- **"Watched in cinema"** flag, with its own tag, filter, table column and CSV column.
- **One TMDB search in the add form**: type a title or paste a TMDB link, pick a result, and the form fills itself in (genres are suggested).
- **Tidier data**: text is trimmed on save, however it came in.
- **Older spreadsheets still import**, with or without the cinema column.

## In numbers

- 15 commits over 3 releases
- 65 files changed: 11,382 lines added, 2,129 removed
- 91 automated tests, up from 76
- Built with .NET 10, SQLite and plain JavaScript. Every push to main deploys itself.
