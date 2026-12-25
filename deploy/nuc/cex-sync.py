#!/usr/bin/env python3
"""Fetch CeX data for the movies site's stock tracker and load it into the live DB.

CeX's firewall blocks the VPS (since Dec 2026) but answers a home connection, so this runs on raul-nuc
(/mnt/media/scripts). Run it by hand, from anywhere over Tailscale: logged in to the NUC, type

    cexupdate                                  (~/.local/bin/cexupdate, a wrapper around this script)

or in one go from elsewhere: ssh -t raul-nuc .local/bin/cexupdate

What it does:
  1. asks the VPS which items are on the tracker, and where home is   (ssh movies-vps plan)
  2. fetches CeX's store list, then lets you add stores to check stock around (Tab completes)
  3. fetches each item's details and its stock near home and each chosen store, one CeX call a second
  4. loads it all into the live DB                                    (ssh movies-vps import)

Options:
  --store NAME   also check stock around this CeX store (repeatable; part of the name is enough if it's unique)
  --no-ask       don't ask for stores (also when not run in a terminal)
  --plan-file F  read the plan from a file instead of the VPS (testing)
  --save F       write what would be loaded to a file instead of loading it (testing)

Setup: an SSH key ~/.ssh/movies-cex, authorised on the VPS only for this job (./deploy/vps.sh cex-key),
and a "movies-vps" host in ~/.ssh/config. Python's standard library only.
Source: movies-webapp repo, deploy/nuc/cex-sync.py.
"""

import argparse
import json
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

CEX = "https://wss2.cex.uk.webuy.io/"
# The site's own name for itself. CeX refuses generic bot user agents (e.g. Python's default).
USER_AGENT = "Mozilla/5.0 (compatible; movies-webapp)"
SSH_HOST = "movies-vps"
PAUSE = 1.0  # seconds between CeX calls: be gentle with CeX
DEFAULT_STORE = "Doncaster"  # used only when no account has a home address


class Refused(Exception):
    """CeX answered 403/429: stop calling it for this run."""


def cex(path):
    """CeX's "response" object for an API path, None when it fails. Raises Refused on 403/429."""
    request = urllib.request.Request(CEX + path, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=15) as r:
            return json.load(r).get("response")
    except urllib.error.HTTPError as e:
        if e.code in (403, 429):
            raise Refused(f"CeX refused this connection ({e.code})") from e
        print(f"  CeX answered {e.code} for {path}", file=sys.stderr)
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as e:
        print(f"  CeX didn't answer for {path}: {e}", file=sys.stderr)
    return None


def ssh(command, data=None):
    """Runs one of the two commands the VPS allows this key (plan, import)."""
    result = subprocess.run(
        ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", SSH_HOST, command],
        input=data, capture_output=True, text=True,
    )
    if result.returncode != 0:
        sys.exit(f"ssh {SSH_HOST} {command} failed:\n{result.stderr.strip()}")
    return result.stdout


def store_list(response):
    data = (response or {}).get("data") or {}
    stores = [s for s in data.get("stores") or [] if s.get("storeName")]
    return sorted(stores, key=lambda s: s["storeName"].lower())


def find_stores(stores, text):
    """Exact name (any case) first, else every store whose name contains the text."""
    text = text.strip().lower()
    exact = [s for s in stores if s["storeName"].lower() == text]
    return exact or [s for s in stores if text in s["storeName"].lower()]


def pick_stores(stores, chosen):
    """Asks for stores to add, with Tab completion. Returns the stores chosen."""
    try:
        import readline

        names = [s["storeName"] for s in stores]

        def complete(text, state):
            matches = [n for n in names if text.lower() in n.lower()]
            return matches[state] if state < len(matches) else None

        readline.set_completer_delims("")
        readline.set_completer(complete)
        readline.parse_and_bind("tab: complete")
        readline.parse_and_bind("set completion-ignore-case on")
        readline.parse_and_bind("set show-all-if-ambiguous on")
    except ImportError:
        pass

    while True:
        try:
            text = input("Add a store (Tab completes, Enter to finish): ").strip()
        except EOFError:
            print()
            return chosen
        if not text:
            return chosen
        matches = find_stores(stores, text)
        if not matches:
            print(f"  No CeX store matches \"{text}\".")
            continue
        if len(matches) > 1:
            for i, s in enumerate(matches[:30], 1):
                print(f"  {i:>2}. {s['storeName']}")
            if len(matches) > 30:
                print(f"  … and {len(matches) - 30} more: type more of the name")
            answer = input("  Number(s), e.g. 1 or 1,3 (Enter to skip): ").strip()
            picked = []
            for part in answer.replace(" ", "").split(","):
                if part.isdigit() and 1 <= int(part) <= min(len(matches), 30):
                    picked.append(matches[int(part) - 1])
            matches = picked
        for s in matches:
            if s not in chosen:
                chosen.append(s)
                print(f"  + {s['storeName']}")


def nearest_line(stock):
    data = (stock or {}).get("data") or {}
    nearest = sorted(data.get("nearestStores") or [], key=lambda s: float(s.get("distance") or 0))
    if not nearest:
        return "not in stock"
    return f"nearest {nearest[0].get('storeName')}, {float(nearest[0].get('distance') or 0):.0f} mi"


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--store", action="append", default=[], help="also check stock around this CeX store")
    parser.add_argument("--no-ask", action="store_true", help="don't ask for stores")
    parser.add_argument("--plan-file", help="read the plan from a file instead of the VPS (testing)")
    parser.add_argument("--save", help="write the data to a file instead of loading it (testing)")
    args = parser.parse_args()

    if args.plan_file:
        with open(args.plan_file) as f:
            plan = json.load(f)
    else:
        plan = json.loads(ssh("plan"))
    items = plan.get("items") or []
    homes = plan.get("homes") or []
    print(f"{len(items)} items on the tracker.")
    if not items:
        return 0

    refused = None
    try:
        stores_response = cex("v3/stores")
    except Refused as e:
        sys.exit(f"{e}. Nothing was loaded; try again later.")
    stores = store_list(stores_response)

    # where to check stock: home, plus any stores chosen
    places = [("Home", h["latitude"], h["longitude"]) for h in homes]
    chosen = []
    for name in args.store:
        matches = find_stores(stores, name)
        if len(matches) != 1:
            sys.exit(f"--store {name!r} matches {len(matches)} CeX stores; give more of the name.")
        chosen.append(matches[0])
    if not places and not chosen:
        chosen += find_stores(stores, DEFAULT_STORE)[:1]
    print("Checking stock near: " + ", ".join([p[0] for p in places] + [s["storeName"] for s in chosen]))
    if not args.no_ask and sys.stdin.isatty() and stores:
        chosen = pick_stores(stores, chosen)
    places += [(s["storeName"], s["latitude"], s["longitude"]) for s in chosen]

    fetched = []
    try:
        for n, item in enumerate(items, 1):
            sku = item["sku"]
            quoted = urllib.parse.quote(sku, safe="")
            time.sleep(PAUSE)
            detail = cex(f"v3/boxes/{quoted}/detail")
            entry = {"sku": sku, "detail": detail, "stock": []}
            fetched.append(entry)
            for _, lat, lon in places:
                time.sleep(PAUSE)
                stock = cex(f"v3/boxes/{quoted}/neareststores?latitude={lat}&longitude={lon}")
                if stock is not None:
                    entry["stock"].append({"latitude": lat, "longitude": lon, "response": stock})

            box = (((detail or {}).get("data") or {}).get("boxDetails") or [{}])[0]
            name = box.get("boxName") or item.get("title") or sku
            price = f"£{box['sellPrice']:g}" if isinstance(box.get("sellPrice"), (int, float)) else "no price"
            where = nearest_line(entry["stock"][0]["response"]) if entry["stock"] else "no stock data"
            print(f"[{n}/{len(items)}] {name}: {price}, {where}")
    except Refused as e:
        refused = e
        print(f"{e}; loading what was fetched so far.", file=sys.stderr)

    payload = json.dumps({"stores": stores_response, "items": fetched})
    if args.save:
        with open(args.save, "w") as f:
            f.write(payload)
        print(f"Saved to {args.save} ({len(payload) // 1024} KB).")
    else:
        print(ssh("import", payload).strip())
    return 1 if refused else 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit("\nStopped; nothing was loaded.")
