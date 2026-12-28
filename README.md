# movies-webapp

Personal film & series collection for **movies.raulblideran.uk**.

- **API:** ASP.NET Core 10 Minimal APIs, EF Core and SQLite.
- **Auth:** ASP.NET Core Identity with users, roles and TOTP two-factor.
- **Front-end:** plain HTML/JS in `src/Movies.Api/wwwroot`. Styles are in `css/site.css` (the default "Picture house" theme). Each film theme is one file in `css/themes/`, plus its hero artwork in `js/theme.js`. The Watchlog and Watchlist open on the **stage** (`js/stage.js`, `css/stage.css`): one title at a time over its TMDB artwork, with a strip of covers underneath; the View menu in the toolbar has the rest: covers, spines, cover flow, a wall and scenes (`js/views.js`, `css/views.css`), and a table. Releases has the same views and opens on its covers. A theme dresses the stage in its own file, through `.stage-text`, `.strip-track` and `.strip-item`. Visitors pick a theme from the top bar, and `?theme=<id>` links straight to one. Hero photos: film stills are loaded from TMDB's image server (credited in the footer); the default theme's cinema photos in `wwwroot/img/` are by Eden, Janine and Jim on Wikimedia Commons, CC BY 2.0.

The only thing your machine needs is **podman**. The .NET SDK lives in the dev container.

## Quick start

```bash
./dev.sh                                    # build the image (first time), start the API + site → http://localhost:5080
./dev.sh import data/movies-sheet-export.csv  # one-off: load the collection (CSV export of the old Google Sheet)
./dev.sh create-user raul --role Admin      # create your account (prompts for a password, 12+ chars)
```

Then sign in with **Sign in** in the top bar, or open `http://localhost:5080/?admin`. The first time you sign in you have to set up an authenticator app (Aegis, 2FAS, Google Authenticator…). Save the recovery codes it shows you.

Settings live in `.env.dev`, which is git-ignored and created from `.env.dev.example` on the first run:

| Variable | |
|---|---|
| `Tmdb__ApiKey` | TMDB key, used for the poster search and poster lookup on import |
| `Auth__RequireMfa` | `true` (default): users must enrol 2FA before they can edit anything |
| `Tmdb__BackgroundSync` | `true` (default): fetch each title's runtime, synopsis, trailer, collection and credits from TMDB shortly after startup and daily (refreshed after 30 days) |

The app itself never calls CeX, here or live: `Cex:LiveCalls` is off by default, and it covers the price and stock
lookups, the background jobs and the pictures. Everything from CeX comes through `cexupdate` on the NUC (below).
If CeX ever lets the server back in, `Cex__LiveCalls=true` in `app.env` turns it all on again (locally it then goes
through the `cex-proxy-movies-dev` proxy, `appsettings.Development.json`).

### CeX data from the NUC (`cex-sync.py`)

Since 18 Dec 2026 CeX's firewall answers "Sorry, you have been blocked" to the VPS and to the Deno relays. It still
answers a home connection, as long as the client names itself honestly (`Mozilla/5.0 (compatible; movies-webapp)`;
CeX refuses generic bot user agents such as Python's default). So the stock tracker's data comes from raul-nuc:

```bash
cexupdate                                  # the tracker; logged in to the NUC (over Tailscale, from anywhere)
ssh -t raul-nuc .local/bin/cexupdate       # the same in one go
cexupdate --collection                     # the prices of the discs on the shelf, every so often
```

`cexupdate` is `~/.local/bin/cexupdate` on the NUC, a wrapper that runs `python3 /mnt/media/scripts/cex-sync.py "$@"`,
so re-copying the script through the share, which drops its execute bit, doesn't break the command. It asks nothing:
it just runs (about 30 CeX calls for 14 items).

1. `ssh movies-vps plan`: the tracker's items.
2. It fetches CeX's store list (for the stores' coordinates), then two calls per item, a second apart: its details,
   and every store that has it. CeX's nearest-stores call normally stops at the 10 nearest, but with `count=` it lists
   them all, wherever it's asked from (GTA V on PS4: 253 of 391 stores in one 160 KB answer). It stops at CeX's first
   refusal and keeps what it has.
3. `ssh movies-vps import`: names, pictures and prices go onto the tracker's items. The store list and each item's
   stores are kept for the page (table `CexSyncedData`; stock goes after 30 days, or when the item stops being
   tracked).

An item added on the page is saved with just its code; the next `cexupdate` fills it in.

`cexupdate --collection` leaves the tracker alone and updates the shelf: `ssh movies-vps plan-collection` lists the
products of the releases still owned, CeX's website search (`search.webuy.io`, unofficial) gives the prices of 100 of
them per request, and `import` records them as today's point in the price history (`CexPriceSnapshots`), along with
CeX's names. A second run the same day replaces that day's prices. The search takes the id and key CeX's website gives
every browser; if CeX changes them, the script says so and loads nothing. Prices stay dated on the site, and Stats
draws the time between runs to scale. A new release has no picture copy of its own (it shows CeX's link).

`/api/cex/stores` and `/api/cex/{sku}/stores` serve the last import, with an
`X-Cex-As-Of` header, and the page shows "as of …". Distances are measured from whichever store or home you look from.
With `Cex:LiveCalls` on, live answers win.

The source is `deploy/nuc/cex-sync.py`; copy it to the NUC's `/mnt/media/scripts` after changing it (nothing else needed). The NUC's key
(`~/.ssh/movies-cex` there, host `movies-vps` in its `~/.ssh/config`) may only run `deploy/movies-cex-sync`, which
offers `plan`, `plan-collection` and `import` through the app's CLI (`cex-plan [--collection]`, `cex-import`) in a throwaway container with no network.
`./deploy/vps.sh cex-key "<public key>"` installs it; run it again with the same key after changing that script.

## dev.sh

| Command | |
|---|---|
| `./dev.sh` / `up` | `dotnet watch` in pod `movies-dev`; hot-reloads C#, HTML and JS |
| `./dev.sh test` | run the test suite |
| `./dev.sh ef migrations add <Name>` | EF Core migrations (applied automatically on startup) |
| `./dev.sh import <file.csv or url> [--replace] [--no-posters]` | import a sheet-format CSV. Dates can be `dd/MM/yyyy` or `MM/yyyy`; month-only dates get a random day in that month |
| `./dev.sh create-user <name> [--role Admin\|Editor]` | create a user from the CLI |
| `./dev.sh fill-years [--dry-run]` | a release year for every title without one, from TMDB: a linked title takes its film's year (and that film's poster if its cover isn't one of them); an unlinked one is matched by name (the most popular film or series, or the one with the cover it already has). Lists links that look wrong without changing them |
| `./dev.sh shell` / `./dev.sh dotnet …` | shell or any dotnet command inside the container |
| `./dev.sh rebuild` / `down` / `nuke` | rebuild the image; remove the pod; remove the pod **and** data volumes |

If the app is running, these commands `exec` into it; otherwise they run in a throwaway container in the same pod.

**Volumes:**
- `movies-data` → `/data` holds `movies.db` and the cookie/2FA key ring (`/data/keys`).
- `movies-nuget` caches packages.

**Rootless, SELinux-friendly:**
- The repo is mounted with `:z`.
- `--userns=keep-id` keeps the files the container writes (`bin/`, `obj/`, migrations) owned by you.

**VS Code / Rider.** `.devcontainer/devcontainer.json` uses the same image if you want debugger integration.

**Peek at the DB:** `./dev.sh shell` then `sqlite3 /data/movies.db`.

## Users and security

- **Roles.** **Admin** manages titles and users. **Editor** manages titles only. Anyone not signed in can only read.
- **No public sign-up.** Admins add users from **Users** in the top bar, or with `./dev.sh create-user`.
- **Passwords.**
  - Minimum 12 characters.
  - 5 failed attempts lock the account for 15 minutes.
  - Sign-in endpoints are also limited to 10 requests per minute per IP.
- **Two-factor.**
  - Uses TOTP with 10 one-time recovery codes.
  - "Don't ask again on this device" lasts 30 days.
  - From Users, an Admin can reset a user's 2FA, reset their password (a random one is shown once), lock them, or delete them.
- **Cookies.**
  - HttpOnly and `SameSite=Strict`, and Secure outside development.
  - Sessions are re-validated every minute, so locks, role changes and resets apply almost immediately.

## API

| | Auth |
|---|---|
| `GET /api/titles[?list=watched\|watchlist]`, `GET /api/titles/{id}` | public; each title has a `list` (Watched = the Watchlog, Watchlist = to watch) and its `watches` |
| `POST /api/titles`, `PUT /api/titles/{id}`, `DELETE /api/titles/{id}` | Editor + 2FA; `watches` sent with a title is its whole list (by id: changed, kept or removed; without an id: added); left out, they stay as they are |
| `POST /api/titles/{id}/watches`, `PUT /api/watches/{id}`, `DELETE /api/watches/{id}` | Editor + 2FA; one watch (date or none, with Bogdan, in the cinema, notes). Each answers with the title as it is now |
| `GET /api/goals`, `PUT /api/goals/{year}`, `DELETE /api/goals/{year}` | read public, write Editor + 2FA; the Stats page's yearly goal (watches) |
| `GET /api/titles/people` | public; directors/creators and top-billed cast of every title (TMDB credits), for the Stats page's People |
| `GET /api/tmdb/collection/{id}` | public, rate-limited, cached 24h; a TMDB collection's films, for franchise progress in the title popup |
| `GET /api/tmdb/person/{id}` | public, rate-limited, cached 24h; a person and their work, for `/people/{id}` |
| `GET /api/coming-soon` | public, cached 12h; films not out yet from franchises you've started and your most-watched directors (the Watchlist page) |
| `GET /api/export.csv` | Editor + 2FA; same columns as the old sheet (the Watchlog only) |
| `GET /api/cex/{sku}` | public; the last recorded CeX prices, with their date (`asOf`) |
| `GET /api/cex/stock` | public; the last imported stock of every tracked item, without distances (for the offline copy) |
| `GET /api/tmdb/search?q=&year=&anime=` | Editor + 2FA |
| `GET /api/tmdb/details?link=` | Editor + 2FA; film/series details from a pasted themoviedb.org link (fills the add/edit form) |
| `POST /api/auth/login`, `/login/mfa`, `/logout`, `GET /api/auth/me` | |
| `/api/account/password`, `/api/account/mfa/*` | signed in |
| `GET/PUT/DELETE /api/account/address` | signed in; your home address. Its postcode is located with postcodes.io (only the postcode is sent) |
| `GET /api/cex/{sku}/stores/home` | signed in; stores with the item in stock, nearest your address first (the coordinates stay on the server) |
| `/api/users/*` | Admin + 2FA |

## Layout

```
Containerfile, dev.sh           dev environment
src/Movies.Api/
  Program.cs                    DI, Identity, policies, rate limits
  LinkPreview.cs                the og: tags chat apps read, filled into {{meta}} on the Watchlog and Watchlist pages
  Cli.cs                        import / create-user commands
  Data/                         AppUser (an Identity user with a home address for the CeX tracker),
                                Title (on the Watchlog or the Watchlist) and its watches (WatchSummary works out
                                the title's first/latest watch, count, Bogdan and cinema from them), releases,
                                yearly goals, DbContext, migrations
  Endpoints/                    titles, releases, auth/account, users, CeX/TMDB
  Import/SheetCsv.cs            sheet CSV ⇄ Title
  Services/                     TMDB, CeX and postcodes.io clients
  wwwroot/                      index.html (Watchlog) and watchlist.html (Watchlist), both run by js/app.js,
                                with js/lists.js saying where each list lives; js/auth.js (sign-in, 2FA, users),
                                js/admin.js (edit controls), js/editor.js (the add/edit form), js/pick.js (Pick for me),
                                js/title-modal.js (the title popup: trailer, franchise progress, watch history),
                                js/ticket-image.js (its Share button: the ticket as a picture, drawn in the browser),
                                js/scanner.js (Releases' Scan: is this barcode on the shelf? and the release form's; read by zxing-wasm in js/vendor/zxing),
                                js/watch-dialog.js (add/edit/delete one watch), watches.html + js/watches-page.js
                                (/watches, every watch, for editors), person.html + js/person.js (/people/{id}),
                                js/coming-soon.js (the Watchlist's Coming soon),
                                stats.html + js/stats.js, stats-cex.js, stats-review.js (Watchlog, Releases, Year in review),
                                js/datepicker.js (themed date picker), edit.html + js/edit-page.js
                                (/titles/new, /watchlist/new and /titles/{id}/edit: the form on its own page),
                                manifest.webmanifest + icons/ + sw.js + js/pwa.js + offline.html (installable
                                app, which saves everything to read offline: see "Offline")
tests/Movies.Api.Tests/         CSV parsing + API/auth integration tests
docs/watch-diary.md             how titles' old watch summaries became one record per watch
```

## Offline

The installed app keeps a copy of the site on the device, about 28 MB: every page but the forms and people, the
collection, releases, CeX's last stock and prices, and every cover (not the wide artwork behind the Stage). It saves
it when opened, at most once an hour or after an edit, and with **Update now** in the account menu (in the footer when
signed out), which says when that was. An ordinary browser tab only keeps what it has opened.

- `sw.js` does the saving. The data, covers and fonts have caches of their own, so a deploy doesn't throw them away,
  and a new version takes over only once it has all been downloaded.
- With no connection, or no answer in 4 seconds, the pages show the saved copy. It's for reading: edits, signing in
  and TMDB need a connection.
- Distances on the CeX page are measured on the device, from a store or your location. Home isn't kept on it, so
  offline it's never measured from there.
- Before a trip: run `cexupdate`, then open the app.

## Production (movies.raulblideran.uk)

Runs on an IONOS VPS (Rocky Linux 10). There are **no open web ports**: `cloudflared` keeps an
outbound Cloudflare Tunnel open, and the tunnel's published route sends `movies.raulblideran.uk`
to `http://localhost:8080`.

- **App user:** a dedicated `movies` user (no sudo, no login shell) runs everything with rootless
  podman quadlets (`deploy/quadlet/`).
- **Pod:** the app and `cloudflared` share a pod. The app's filesystem is read-only, apart from the
  `movies-data` volume, which holds the DB and key ring.
- **Updates:** `podman-auto-update` checks GHCR every 2 minutes. GitHub Actions publishes
  `ghcr.io/raulblideran/movies-webapp:latest` on every push to `main`.
- **Backups:** the SQLite DB is backed up nightly to `/home/movies/backups`, keeping 30 days.

Day to day, from this repo (the server address is in `deploy/secrets/host`):

```bash
./deploy/vps.sh status                         # services and timers
./deploy/vps.sh logs [app|tunnel]
./deploy/vps.sh create-user <name> --role Admin
./deploy/vps.sh push-image                     # deploy a local build right now
./deploy/vps.sh update                         # pull the latest GHCR image right now
./deploy/vps.sh backup                         # back up and download to ./backups/
./deploy/vps.sh cex-add <link> [<link> …]      # track CeX products (or paste links on /cex when signed in)
./deploy/vps.sh cex-key "<public key>"         # let the NUC's cex-sync.py key load CeX data, and nothing else
./deploy/vps.sh fill-years [--dry-run]         # release years (and matching covers) for titles without one
./deploy/vps.sh install                        # re-apply config after editing deploy/ or deploy/secrets/
./deploy/vps.sh restore <backup.db>            # roll the live DB back to a backup
./deploy/vps.sh reset-db                       # back up, then wipe the live DB (titles, users, CeX items)
```

Secrets live in `deploy/secrets/` (git-ignored; see the `*.example` files):
- `app.env`: TMDB key
- `cloudflared.env`: tunnel token
- `ghcr.env`: a **classic** GitHub token with only `read:packages`. Fine-grained tokens can't read
  GHCR. Without it, auto-update is off and you deploy with `push-image`.

### Moving to a new server (or reinstalling this one)

Works on any Rocky / Alma / RHEL 9-10 server. Everything except the data is installed by cloud-init on first boot.

1. **Build the User Data:** `./deploy/build-cloud-init.sh`. This writes `deploy/secrets/cloud-init.yaml`,
   which contains secrets and is git-ignored. If you're reinstalling the same server, run
   `./deploy/vps.sh backup` **first**.
2. **Create or reinstall the server** with that file as its **User Data** (IONOS: Advanced Options → User Data, type
   *Cloud Config*). Set a root password and keep it in Bitwarden; it's only for the provider's console.
3. **Switch over:** `./deploy/migrate.sh <new-ip>`. This:
   - takes a fresh backup from the current server (or uses the newest file in `./backups/`)
   - waits for provisioning to finish
   - restores the database and stops the old server's tunnel
   - points `deploy/vps.sh` at the new server, and checks the public site

On first boot, `provision.sh` (log: `/var/log/movies-provision.log`):
- fixes networking (`fix-network.sh`). IONOS's config targets `ens3`, but the NIC is `ens6`.
- creates the key-only admin user and turns off root and password SSH logins
- installs packages, the firewall (SSH only) and automatic security updates (`harden-server.sh`)
- sets up the `movies` user, quadlets, secrets, the registry login and timers, then pulls the app and starts it
  (`setup-server.sh`)

All of these scripts are idempotent. To re-apply config to a running server, use `./deploy/vps.sh install`.

Signed-in sessions don't carry over to a new server (the cookie key ring isn't migrated), so sign in again
afterwards. Accounts, 2FA and all data do carry over.
