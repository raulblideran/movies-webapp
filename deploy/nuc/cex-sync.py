#!/usr/bin/env python3
"""Fetch CeX data for the movies site's stock tracker and load it into the live DB.

CeX's firewall blocks the VPS (since Dec 2026) but answers a home connection, so this runs on raul-nuc
(/mnt/media/scripts). Run it by hand, from anywhere over Tailscale: logged in to the NUC, type

    cexupdate                                  (~/.local/bin/cexupdate, a wrapper around this script)

or in one go from elsewhere: ssh -t raul-nuc .local/bin/cexupdate

What it does:
  1. asks the VPS which items are on the tracker                     (ssh movies-vps plan)
  2. fetches CeX's store list (for the stores' coordinates)
  3. for each item, two CeX calls a second apart: its details (name, picture, prices) and every store that has
     it (CeX's nearest-stores call with count=, which lists all of them wherever it's asked from)
  4. loads it all into the live DB                                    (ssh movies-vps import)
The site then measures distances from whichever store or home you look from.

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


def ssh(command, data=None):
    """Runs one of the two commands the VPS allows this key (plan, import)."""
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


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--plan-file", help="read the plan from a file instead of the VPS (testing)")
    parser.add_argument("--save", help="write the data to a file instead of loading it (testing)")
    args = parser.parse_args()

    if args.plan_file:
        with open(args.plan_file) as f:
            plan = json.load(f)
    else:
        plan = json.loads(ssh("plan"))
    items = plan.get("items") or []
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

    payload = json.dumps({"stores": stores, "items": fetched})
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
