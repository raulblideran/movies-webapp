#!/usr/bin/env python3
"""Fetch CeX data for the movies site (the stock tracker, or the collection's prices) and load it into the live DB.

CeX's firewall blocks the VPS (since Dec 2026) but answers a home connection, so this runs on raul-nuc
(/mnt/media/scripts). Run it by hand, from anywhere over Tailscale: logged in to the NUC, type

    cexupdate                                  the tracker (~/.local/bin/cexupdate, a wrapper around this script)
    cexupdate --collection                     the prices of the discs on the shelf, every so often

or in one go from elsewhere: ssh -t raul-nuc .local/bin/cexupdate

What cexupdate does:
  1. asks the VPS which items are on the tracker                     (ssh movies-vps plan)
  2. fetches CeX's store list (for the stores' coordinates)
  3. for each item, two CeX calls a second apart: its details (name, picture, prices) and every store that has
     it (CeX's nearest-stores call with count=, which lists all of them wherever it's asked from)
  4. loads it all into the live DB                                    (ssh movies-vps import)
The site then measures distances from whichever store or home you look from.

What cexupdate --collection does: asks the VPS what's on the shelf (ssh movies-vps plan-collection), then CeX's
website search for all of it, 100 products to a request, and loads the prices as today's point in the price history.
Running it twice in a day just replaces that day's prices. The tracker isn't touched.

Options (testing):
  --plan-file F  read the plan from a file instead of the VPS
  --save F       write what would be loaded to a file instead of loading it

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
# CeX's stock call needs a point, but with count= it lists every store that has the item, so any point does.
ANY_POINT = "latitude=53.52&longitude=-1.13"
ALL_STORES = 1000  # more than CeX has (391 in Dec 2026)

# The search behind uk.webuy.com (Algolia), which answers for many products at once. The id and search-only key are
# the ones CeX's website gives every browser. They're not a promise: if CeX changes them, --collection says so.
SEARCH = "https://search.webuy.io/1/indexes/prod_cex_uk/query"
SEARCH_HEADERS = {
    "X-Algolia-Application-Id": "AKMNO9N60X",
    "X-Algolia-API-Key": "YWE4NjI3NjJhNmM4ZTQxOGI1MWQ0M2Y4Y2YyNjg4ZjBjMjk3MDFmMGEyYjY1ZjM2NmI5NjRlZDI4ZGQwNjIzZXRhZ0ZpbHRlcnM9",
}
SEARCH_FIELDS = ["boxId", "boxName", "sellPrice", "cashPriceCalculated", "exchangePriceCalculated",
                 "categoryFriendlyName", "categoryName", "imageUrls"]
SEARCH_BATCH = 100


class Refused(Exception):
    """CeX answered 403/429: stop calling it for this run."""


def cex(path):
    """CeX's "response" object for an API path, None when it fails. Raises Refused on 403/429."""
    request = urllib.request.Request(CEX + path, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=20) as r:
            return json.load(r).get("response")
    except urllib.error.HTTPError as e:
        if e.code in (403, 429):
            raise Refused(f"CeX refused this connection ({e.code})") from e
        print(f"  CeX answered {e.code} for {path}", file=sys.stderr)
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as e:
        print(f"  CeX didn't answer for {path}: {e}", file=sys.stderr)
    return None


def search(skus):
    """The products CeX's website search has among these codes. Raises Refused on any failure: there's no retrying."""
    body = {
        "query": "",
        "filters": " OR ".join(f'objectID:"{sku}"' for sku in skus),  # the product code; boxId can't be filtered on
        "hitsPerPage": len(skus),
        "attributesToRetrieve": SEARCH_FIELDS,
        "attributesToHighlight": [],
    }
    headers = {"User-Agent": USER_AGENT, "Accept": "application/json", "Content-Type": "application/json", **SEARCH_HEADERS}
    try:
        with urllib.request.urlopen(urllib.request.Request(SEARCH, json.dumps(body).encode(), headers), timeout=20) as r:
            return json.load(r)["hits"]
    except urllib.error.HTTPError as e:
        hint = " (its website's search key may have changed: see SEARCH_HEADERS)" if e.code in (400, 401, 403, 404) else ""
        raise Refused(f"CeX's search answered {e.code}{hint}") from e
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError, KeyError) as e:
        raise Refused(f"CeX's search didn't answer properly: {e!r}") from e


def ssh(command, data=None):
    """Runs one of the commands the VPS allows this key (plan, plan-collection, import)."""
    result = subprocess.run(
        ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", SSH_HOST, command],
        input=data, capture_output=True, text=True,
    )
    if result.returncode != 0:
        sys.exit(f"ssh {SSH_HOST} {command} failed:\n{result.stderr.strip()}")
    return result.stdout


def in_stock(stock):
    """How many stores have it, from CeX's answer (quantities are 1, 2, 3 or "4+")."""
    data = (stock or {}).get("data") or {}
    return sum(1 for s in data.get("nearestStores") or [] if str(s.get("quantityOnHand") or "0").rstrip("+") not in ("", "0"))


def read_plan(args, command):
    if args.plan_file:
        with open(args.plan_file) as f:
            return json.load(f).get("items") or []
    return json.loads(ssh(command)).get("items") or []


def load(args, data):
    payload = json.dumps(data)
    if args.save:
        with open(args.save, "w") as f:
            f.write(payload)
        print(f"Saved to {args.save} ({len(payload) // 1024} KB).")
    else:
        print(ssh("import", payload).strip())


def pounds(value):
    return f"£{value:.2f}" if isinstance(value, (int, float)) else "?"


def collection(args):
    """cexupdate --collection: today's prices for the discs on the shelf."""
    items = read_plan(args, "plan-collection")
    print(f"{len(items)} products on the shelf.")
    if not items:
        return 0

    refused = None
    hits = {}
    for start in range(0, len(items), SEARCH_BATCH):
        if start:
            time.sleep(PAUSE)
        try:
            for hit in search([i["sku"] for i in items[start:start + SEARCH_BATCH]]):
                hits[hit.get("boxId")] = hit
        except Refused as e:
            refused = e
            break
    if refused:
        if not hits:
            sys.exit(f"{refused}. Nothing was loaded.")
        print(f"{refused}; loading what was fetched so far.", file=sys.stderr)

    if not hits:
        sys.exit("CeX's search found none of them, so something about it has changed. Nothing was loaded.")

    missing = []
    for item in items:
        hit = hits.get(item["sku"])
        if hit is None:
            missing.append(item)
            continue
        print(f"{hit.get('boxName') or item['sku']}: {pounds(hit.get('sellPrice'))}, "
              f"{pounds(hit.get('cashPriceCalculated'))} cash, {pounds(hit.get('exchangePriceCalculated'))} voucher")
    if missing and not refused:
        print(f"\nCeX's search doesn't list {len(missing)} of them; they keep their last prices:")
        for item in missing:
            print(f"  {item.get('title') or '?'} ({item['sku']})")
    print()
    load(args, {"collection": list(hits.values())})
    return 1 if refused else 0


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--plan-file", help="read the plan from a file instead of the VPS (testing)")
    parser.add_argument("--save", help="write the data to a file instead of loading it (testing)")
    parser.add_argument("--collection", action="store_true", help="the prices of the discs on the shelf, not the tracker")
    args = parser.parse_args()
    if args.collection:
        return collection(args)

    items = read_plan(args, "plan")
    print(f"{len(items)} items on the tracker.")
    if not items:
        return 0

    refused = None
    try:
        stores = cex("v3/stores")
    except Refused as e:
        sys.exit(f"{e}. Nothing was loaded; try again later.")

    fetched = []
    try:
        for n, item in enumerate(items, 1):
            sku = item["sku"]
            quoted = urllib.parse.quote(sku, safe="")
            time.sleep(PAUSE)
            detail = cex(f"v3/boxes/{quoted}/detail")
            entry = {"sku": sku, "detail": detail, "allStock": None}
            fetched.append(entry)
            time.sleep(PAUSE)
            entry["allStock"] = cex(f"v3/boxes/{quoted}/neareststores?{ANY_POINT}&count={ALL_STORES}")

            box = (((detail or {}).get("data") or {}).get("boxDetails") or [{}])[0]
            name = box.get("boxName") or item.get("title") or sku
            price = f"£{box['sellPrice']:g}" if isinstance(box.get("sellPrice"), (int, float)) else "no price"
            if entry["allStock"] is None:
                where = "no stock data"
            else:
                count = in_stock(entry["allStock"])
                where = "not in stock anywhere" if count == 0 else f"in {count} store{'s' if count != 1 else ''}"
            print(f"[{n}/{len(items)}] {name}: {price}, {where}")
    except Refused as e:
        refused = e
        print(f"{e}; loading what was fetched so far.", file=sys.stderr)

    load(args, {"stores": stores, "items": fetched})
    return 1 if refused else 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit("\nStopped; nothing was loaded.")
