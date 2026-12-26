#!/usr/bin/env bash
# Manage the production server from your machine.
#
#   ./deploy/vps.sh install          first-time setup / re-apply config (copies deploy files + secrets, runs setup-server.sh)
#   ./deploy/vps.sh push-image       build the image locally and copy it to the server (no registry needed)
#   ./deploy/vps.sh update           pull & restart now (instead of waiting for the 2-minute auto-update)
#   ./deploy/vps.sh status | logs [app|tunnel]
#   ./deploy/vps.sh create-user <name> [--role Admin|Editor]
#   ./deploy/vps.sh delete-user <name>
#   ./deploy/vps.sh import <local.csv> [--replace]
#   ./deploy/vps.sh cex-add <cex-link> [<cex-link> …]   track CeX products on /cex
#   ./deploy/vps.sh cex-key "<public key>"           let the NUC's cex-sync.py key load CeX data (and nothing else)
#   ./deploy/vps.sh fill-years [--dry-run]               release years (and matching covers) for titles without one
#   ./deploy/vps.sh backup           run a backup now and download the newest one to ./backups/
#   ./deploy/vps.sh ssh
#
#   ./deploy/vps.sh restore <backup.db>  replace the live database with a backup (app restarts)
#   ./deploy/vps.sh reset-db             back up, then delete the live database: titles, users and CeX items (app restarts empty)
#
# The server address comes from deploy/secrets/host (e.g. "raul@203.0.113.10"), or $VPS_HOST.
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOST_FILE="$DIR/secrets/host"
if [[ -n "${VPS_HOST:-}" ]]; then
    HOST="$VPS_HOST"
else
    [[ -f "$HOST_FILE" ]] || { echo "Put the server address in deploy/secrets/host, e.g. raul@1.2.3.4" >&2; exit 1; }
    HOST="$(tr -d '[:space:]' < "$HOST_FILE")"
fi
IMAGE=ghcr.io/raulblideran/movies-webapp:latest

# Run a command as the "movies" service user.
as_movies() {
    local cmd; printf -v cmd '%q ' "$@"
    ssh "$HOST" "cd / && sudo -u movies XDG_RUNTIME_DIR=/run/user/\$(id -u movies) DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/\$(id -u movies)/bus bash -c 'cd ~ && $cmd'"
}

cmd="${1:-status}"; shift || true
case "$cmd" in
    install)
        for f in app.env cloudflared.env ghcr.env; do
            [[ -f "$DIR/secrets/$f" ]] || { echo "Missing deploy/secrets/$f (see deploy/secrets/*.example)" >&2; exit 1; }
        done
        tmp="$(ssh "$HOST" mktemp -d)"
        tar -C "$DIR" -czf - quadlet secrets/app.env secrets/cloudflared.env secrets/ghcr.env backup.sh \
            movies-backup.service movies-backup.timer podman-auto-update.timer.conf setup-server.sh \
            | ssh "$HOST" "tar -C $tmp -xzf -"
        ssh -t "$HOST" "sudo bash $tmp/setup-server.sh $tmp; rc=\$?; rm -rf $tmp; exit \$rc"
        ;;
    push-image)
        cd "$DIR/.."
        podman build --target runtime -t "$IMAGE" -f Containerfile .
        podman save "$IMAGE" | gzip -1 | ssh "$HOST" "cd / && gunzip | sudo -u movies XDG_RUNTIME_DIR=/run/user/\$(id -u movies) podman load"
        as_movies systemctl --user restart movies-app.service
        echo "Deployed local build."
        ;;
    update)
        as_movies podman auto-update
        ;;
    status)
        as_movies systemctl --user --no-pager status movies-app.service cloudflared.service podman-auto-update.timer movies-backup.timer | grep -E "●|Active:|Trigger:" || true
        ;;
    logs)
        unit=movies-app; [[ "${1:-app}" == tunnel ]] && unit=cloudflared
        as_movies journalctl --user -u "$unit" -n 100 --no-pager
        ;;
    create-user)
        # Password is read from your terminal and piped over SSH (never stored or put on a command line).
        read -rsp "Password for $1: " pw; echo
        printf '%s\n' "$pw" | ssh "$HOST" "cd / && sudo -u movies XDG_RUNTIME_DIR=/run/user/\$(id -u movies) podman run --rm -i --read-only -v movies-data:/data $IMAGE create-user $(printf '%q ' "$@")"
        ;;
    delete-user)
        name="${1:?usage: delete-user <name>}"
        [[ "$name" =~ ^[A-Za-z0-9._@+-]+$ ]] || { echo "Unexpected characters in username" >&2; exit 1; }
        read -rp "Delete user '$name' from the live site? [y/N] " ok
        [[ "$ok" == [yY] ]] || exit 1
        # Identity's tables cascade from AspNetUsers (roles, tokens, recovery codes, logins).
        sql="PRAGMA foreign_keys=ON; DELETE FROM AspNetUsers WHERE NormalizedUserName = upper('$name'); SELECT changes() || ' user(s) deleted';"
        ssh "$HOST" "cd / && sudo -u movies XDG_RUNTIME_DIR=/run/user/\$(id -u movies) bash -c 'cd ~ && podman unshare sqlite3 \$(podman volume inspect movies-data --format {{.Mountpoint}})/movies.db'" <<< "$sql"
        ;;
    import)
        file="$1"; shift
        # Hand the file to the movies user so SELinux can label it for the container.
        ssh "$HOST" "cd / && sudo install -o movies -g movies -m 644 /dev/stdin /home/movies/import.csv" < "$file"
        ssh "$HOST" "cd / && sudo -u movies XDG_RUNTIME_DIR=/run/user/\$(id -u movies) podman run --rm --read-only -v movies-data:/data -v /home/movies/import.csv:/import.csv:ro,z --env-file /home/movies/.config/movies/app.env $IMAGE import /import.csv $(printf '%q ' "$@"); sudo rm -f /home/movies/import.csv"
        ;;
    cex-add)
        ssh "$HOST" "cd / && sudo -u movies XDG_RUNTIME_DIR=/run/user/\$(id -u movies) podman run --rm --read-only -v movies-data:/data --env-file /home/movies/.config/movies/app.env $IMAGE cex-add $(printf '%q ' "$@")"
        ;;
    cex-key)
        # The NUC's cex-sync.py key: it may only run deploy/movies-cex-sync (plan / plan-collection / import), nothing else.
        # Run it again with the same key to update that script on the server.
        key="${1:?usage: vps.sh cex-key \"ssh-ed25519 AAAA… comment\"}"
        [[ "$key" =~ ^ssh-(ed25519|rsa)\ [A-Za-z0-9+/=]+ ]] || { echo "That doesn't look like an SSH public key." >&2; exit 1; }
        scp -q "$DIR/movies-cex-sync" "$HOST:/tmp/movies-cex-sync"
        ssh "$HOST" "sudo install -m 0755 -o root -g root /tmp/movies-cex-sync /usr/local/bin/movies-cex-sync && rm /tmp/movies-cex-sync"
        body="$(awk '{print $1" "$2}' <<<"$key")"
        line="restrict,command=\"/usr/local/bin/movies-cex-sync\" $body nuc-cex-sync"
        ssh "$HOST" "grep -qF '$body' ~/.ssh/authorized_keys || echo '$line' >> ~/.ssh/authorized_keys"
        echo "Installed: that key can only run 'plan', 'plan-collection' and 'import'."
        ;;
    fill-years)
        ssh "$HOST" "cd / && sudo -u movies XDG_RUNTIME_DIR=/run/user/\$(id -u movies) podman run --rm --read-only -v movies-data:/data --env-file /home/movies/.config/movies/app.env $IMAGE fill-years $(printf '%q ' "$@")"
        ;;
    restore)
        file="${1:?usage: restore <backup.db>}"
        [[ "$(head -c 15 "$file")" == "SQLite format 3" ]] || { echo "$file is not a SQLite database" >&2; exit 1; }
        ssh "$HOST" "cd / && sudo install -o movies -g movies -m 600 /dev/stdin /home/movies/restore.db" < "$file"
        # The app runs as the image's "app" user (uid 1654); podman unshare maps uids the same way the container does.
        # The script goes over stdin to avoid nested quoting.
        ssh "$HOST" 'cd / && sudo -u movies XDG_RUNTIME_DIR=/run/user/$(id -u movies) DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$(id -u movies)/bus bash -s' <<'SCRIPT'
set -euo pipefail
cd ~
systemctl --user stop movies-app.service
vol="$(podman volume inspect movies-data --format '{{.Mountpoint}}')"
podman unshare sh -c 'rm -f "$1/movies.db-wal" "$1/movies.db-shm" && cp "$2" "$1/movies.db" && chown 1654:1654 "$1/movies.db"' _ "$vol" "$HOME/restore.db"
rm -f ~/restore.db
systemctl --user start movies-app.service
SCRIPT
        echo "Restored $file."
        ;;
    reset-db)
        read -rp "Delete ALL live data (titles, users, CeX items)? A backup is taken first. Type 'reset' to go on: " ok
        [[ "$ok" == reset ]] || exit 1
        "$0" backup
        # Same steps as restore, without the copy: the app recreates an empty DB on startup (migrations).
        ssh "$HOST" 'cd / && sudo -u movies XDG_RUNTIME_DIR=/run/user/$(id -u movies) DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$(id -u movies)/bus bash -s' <<'SCRIPT'
set -euo pipefail
cd ~
systemctl --user stop movies-app.service
vol="$(podman volume inspect movies-data --format '{{.Mountpoint}}')"
podman unshare sh -c 'rm -f "$1/movies.db" "$1/movies.db-wal" "$1/movies.db-shm"' _ "$vol"
systemctl --user start movies-app.service
SCRIPT
        echo "Live database reset. Next: import, cex-add, create-user."
        ;;
    backup)
        as_movies .local/bin/movies-backup
        mkdir -p backups
        latest="$(ssh "$HOST" "sudo ls -1t /home/movies/backups | head -1")"
        ssh "$HOST" "sudo cat /home/movies/backups/$latest" > "backups/$latest"
        echo "Downloaded backups/$latest"
        ;;
    ssh)
        exec ssh "$HOST"
        ;;
    *)
        sed -n '2,17p' "$0"; exit 1 ;;
esac
