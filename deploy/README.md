# Public servers: demo and community catalog

How the public demo at **railtally.app** and the community catalog at **catalog.railtally.app** run, on one small VPS (about 1 GB of memory and 20 GB of disk is plenty). This is for the RailTally project's own servers. To run RailTally for your collection, see the main [README](../README.md) instead.

| Service   | Address                       | What it is                                                                                     |
| --------- | ----------------------------- | ---------------------------------------------------------------------------------------------- |
| `caddy`   | ports 80 and 443              | HTTPS certificates (Let's Encrypt, renewed automatically) and the front door                   |
| `demo`    | https://railtally.app         | RailTally with `RAILTALLY_DEMO`: each visitor gets a private sandbox, deleted when left unused |
| `catalog` | https://catalog.railtally.app | The community product catalog: search API, nightly export, admin at `/admin`                   |

Only Caddy is reachable from the internet. The demo and the catalog sit on a private Docker network and trust forwarded visitor addresses only from Caddy's fixed address on it (172.31.250.2), not from each other.

## 1. The server (once)

On a fresh Ubuntu 24.04 (or Debian 12) VPS, as root, then as your own user:

1. **Your own user with SSH keys, no password logins.** Create a user, add your public key to `~/.ssh/authorized_keys`, then in `/etc/ssh/sshd_config` set `PasswordAuthentication no` and `PermitRootLogin no`, and `systemctl restart ssh`. Check you can still log in from a second terminal before closing the first.
2. **Firewall:** `ufw allow OpenSSH && ufw allow 80/tcp && ufw allow 443 && ufw enable`. (Docker publishes only Caddy's ports; the demo and catalog aren't published, so ufw's usual Docker caveat doesn't open anything else.)
3. **Automatic security updates:** `apt install unattended-upgrades && dpkg-reconfigure -plow unattended-upgrades`.
4. **Docker** from Docker's own repository (Engine + Compose plugin): https://docs.docker.com/engine/install/ubuntu/ , then add your user to the `docker` group and log in again.
5. **Logs kept 7 days** (the privacy page promises it: Caddy's error lines carry visitors' addresses). The containers log to the system journal (`compose.yaml`); keep it 7 days, and stop Ubuntu copying their lines into `/var/log/syslog` (kept about 5 weeks):

   ```sh
   sudo mkdir -p /etc/systemd/journald.conf.d
   printf '[Journal]\nMaxRetentionSec=7day\nMaxFileSec=1day\nSystemMaxUse=1G\n' | sudo tee /etc/systemd/journald.conf.d/railtally.conf
   sudo systemctl restart systemd-journald
   # Only where rsyslog is installed (Ubuntu has it; a plain Debian 12 doesn't):
   if systemctl cat rsyslog.service >/dev/null 2>&1; then
     echo 'if $programname startswith "railtally-public" then stop' | sudo tee /etc/rsyslog.d/10-railtally-containers.conf
     sudo systemctl restart rsyslog
   fi
   ```

   Check: `systemd-analyze cat-config systemd/journald.conf | grep MaxRetention` says 7day, and (with rsyslog) after a minute `sudo grep -c railtally-public /var/log/syslog` stops growing.

## 2. DNS (once)

At the domain registrar, point these at the server's IPv4 (A) and, if it has one, IPv6 (AAAA) address:

- `railtally.app` and `www.railtally.app`
- `catalog.railtally.app`

Leave any mail records alone. Caddy can only get certificates once these resolve to the server.

## 3. Start it

```sh
sudo mkdir -p /opt/railtally && sudo chown "$USER" /opt/railtally
git clone https://github.com/RailTally/railtally.git /opt/railtally   # the backup timer expects this path
cd /opt/railtally/deploy
cp .env.example .env        # set RAILTALLY_VERSION; ACME_EMAIL is for certificate notices
docker compose up -d
docker compose ps           # all three "healthy" / "running" after a minute
```

The repository and images are public, so neither the clone nor the image download needs a sign-in.

## 4. The catalog's first admin account (once)

```sh
docker compose exec catalog node apps/catalog/src/main.ts create-admin <username> --name "Your Name"
```

It prints a generated password. Sign in at https://catalog.railtally.app/admin and change it under **Account**. Forgot it later:

```sh
docker compose exec catalog node apps/catalog/src/main.ts reset-admin-password <username>
```

## 5. Check it

- https://railtally.app shows the sign-in page with **Try the demo**; trying it opens a filled sandbox with the demo banner. Check on a phone too.
- https://catalog.railtally.app shows the catalog's home page; `/api/v1/products?q=hopper` answers (an empty list until there's data); `/admin` asks you to sign in.
- `docker compose logs demo` shows "Demo install: visitors get private sandboxes". Every five minutes it removes expired sandboxes.

## Updating

```sh
docker compose pull && docker compose up -d
```

`RAILTALLY_VERSION` pins `major.minor` (e.g. `0.5`), so this picks up patch releases. For a new minor version, change it in `.env` first. The demo needs no backup (sandboxes are temporary; it makes no archives, keeps its pre-migration copy in its own data folder whatever `RAILTALLY_BACKUP_DIR` says, deletes old ones at start, and deletes its pre-migration copy once a migration has worked, so visitors' uploads never outlive their sandbox); the catalog keeps its data across updates in the `catalog-data` volume.

Copy the release's `compose.yaml` (and `Caddyfile`) over yours before pulling when they changed. Since the update that made the catalog trust forwarded addresses only from Caddy (Codex review #23), an old `compose.yaml` with `CATALOG_TRUST_PROXY: "true"` stops the catalog from starting, with a message saying to set `CATALOG_TRUSTED_PROXIES`. The new one gives Caddy the fixed address 172.31.250.2 (the other containers get addresses from 172.31.250.128 up, so they can't take it first). Changing a network's address range means recreating it once: `docker compose down && docker compose up -d` (the data volumes stay).

## Backups

The catalog is the only thing worth keeping (demo sandboxes are temporary). Every night at 03:00 UTC it backs up its database into the `catalog-data` volume (14 kept) and writes the export; **Back up now** in `/admin` makes an extra backup any time. Those copies sit on the server's own disk, so two jobs take them elsewhere (roadmap L11):

| Job                                                  | Runs      | Does                                                                                                                                                                                                                            |
| ---------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `catalog-nightly.sh` (this server)                   | 04:00 UTC | Publishes the export to the public [RailTally/catalog-data](https://github.com/RailTally/catalog-data) repository (a commit only when products changed) and copies the database backups to `/srv/railtally/backups` for pulling |
| `homelab/catalog-backup-pull.sh` (a machine at home) | 05:00 UTC | Pulls those backups over SSH with a read-only account, keeps 30, mirrors the public repository, and sends both to restic: a local disk and Backblaze B2, encrypted                                                              |

The database holds admin accounts and the record of who allowed each upload, so it **never** goes to the public repository, and the B2 copy is encrypted before it leaves home.

### On the server (once)

1. **Push access to the data repository.** A deploy key that can push to `RailTally/catalog-data` and nothing else:

   ```sh
   sudo mkdir -p /etc/railtally
   sudo ssh-keygen -t ed25519 -N "" -C "catalog-data deploy" -f /etc/railtally/catalog-data-key
   sudo cat /etc/railtally/catalog-data-key.pub
   ```

   Add the printed key on GitHub: catalog-data → Settings → Deploy keys → **Add deploy key**, tick **Allow write access**.
2. **The clone it pushes from:**

   ```sh
   sudo mkdir -p /srv/railtally
   sudo GIT_SSH_COMMAND="ssh -i /etc/railtally/catalog-data-key -o IdentitiesOnly=yes" \
     git clone git@github.com:RailTally/catalog-data.git /srv/railtally/catalog-data
   sudo git -C /srv/railtally/catalog-data config user.name "RailTally catalog"
   sudo git -C /srv/railtally/catalog-data config user.email "info@railtally.com"
   ```
3. **A backup account that can only read the backups**, for the machine at home:

   ```sh
   sudo adduser --disabled-password --gecos "" catalog-backup
   sudo mkdir -p ~catalog-backup/.ssh
   ```

   Put the home machine's public key in `~catalog-backup/.ssh/authorized_keys`, as one line starting with the restriction (rrsync comes with rsync on Ubuntu/Debian):

   ```
   command="/usr/bin/rrsync -ro /srv/railtally/backups",restrict ssh-ed25519 AAAA... home-backup
   ```

   Then `sudo chown -R catalog-backup: ~catalog-backup/.ssh && sudo chmod 700 ~catalog-backup/.ssh && sudo chmod 600 ~catalog-backup/.ssh/authorized_keys`.
4. **Settings and timer:**

   ```sh
   printf 'DEPLOY_KEY=/etc/railtally/catalog-data-key\nBACKUP_GROUP=catalog-backup\n' | sudo tee /etc/railtally/catalog-nightly.env
   sudo cp /opt/railtally/deploy/systemd/catalog-nightly.* /etc/systemd/system/
   sudo systemctl daemon-reload && sudo systemctl enable --now catalog-nightly.timer
   sudo systemctl start catalog-nightly.service && journalctl -u catalog-nightly -n 20   # try it now
   ```

   Optional: a free [healthchecks.io](https://healthchecks.io) check, with `PING_URL=` in the same file, emails you if a night is missed.

### At home (once)

On the machine that keeps the copies (Linux with `rsync`, `restic` and `git`):

1. An SSH key for the pull (`ssh-keygen -t ed25519 -f ~/.ssh/catalog-backup -N ""`); its `.pub` goes into the server's `catalog-backup` account (step 3 above). Connect once by hand to accept the server's host key (the nightly job can't answer that question) and check the pull works: `rsync -a --include='catalog-*.sqlite' --exclude='*' -e "ssh -i ~/.ssh/catalog-backup" catalog-backup@<server>: /tmp/x/` (the same options the script uses; without `-a` rsync skips the folder and copies nothing). It should copy the `catalog-*.sqlite` files; delete `/tmp/x` afterwards. `ssh -i ~/.ssh/catalog-backup catalog-backup@<server>` should be refused rather than open a shell.
2. A Backblaze B2 bucket (private), and an application key limited to that bucket.
3. A restic password: `openssl rand -base64 32 | sudo tee /etc/railtally/restic-password` (mode 600). **Save it in your password manager too**; without it nobody can read the backups, including you.
4. Copy `homelab/catalog-backup.env.example` to `/etc/railtally/catalog-backup.env` (mode 600) and fill it in. Copy the script to `/usr/local/bin/`, the `.service` (set `User=`) and `.timer` to `/etc/systemd/system/`, then `systemctl daemon-reload && systemctl enable --now catalog-backup.timer`.

### Restoring the catalog

1. Pick a backup: the newest in the home machine's `pulled/` folder, or from restic (`restic snapshots`, then `restic restore latest --target /tmp/restore`).
2. Copy it to the server (e.g. `scp` into `/opt/railtally/deploy/`), then from that folder:

   ```sh
   docker compose stop catalog
   docker run --rm -v railtally-public_catalog-data:/data -v "$PWD":/r alpine \
     sh -c 'set -e; chown 1000:1000 /data; d=/data/before-restore-$(date +%Y%m%d-%H%M%S); mkdir "$d"; if [ -f /data/catalog.sqlite ]; then cp -a /data/catalog.sqlite "$d"/; fi; if [ -f /data/catalog.sqlite-wal ]; then cp -a /data/catalog.sqlite-wal "$d"/; fi; cp /r/<backup file> /data/catalog.sqlite.new; chown 1000:1000 /data/catalog.sqlite.new; rm -f /data/catalog.sqlite-wal /data/catalog.sqlite-shm; mv /data/catalog.sqlite.new /data/catalog.sqlite' \
     && docker compose start catalog
   ```

   The old `-wal`/`-shm` files must go, or SQLite would replay stale changes onto the restored copy; `1000` is the `node` user the catalog runs as. The current database is kept in a new `before-restore-<date>-<time>` folder in the volume, with its `-wal`: recent changes can still be in that file even after the catalog stops (the 2026-12-14 restore test found 900 KB there and a 4 KB main file). `set -e` stops before anything is deleted if a copy fails (a full disk, say): the backup is copied in beside the live file first and only renamed into place at the end. `cp -a` keeps the saved files owned by the catalog's user, and on a new server with no database yet there is nothing to save, so that step is skipped (the volume is also handed to user 1000 in case it started empty). Once the restored catalog checks out, delete the `before-restore-…` folder so old copies don't fill the disk. Check `/admin`, then delete the backup file from `deploy/`.

   To go back to the saved copy, with the folder's name in place of `<saved folder>`:

   ```sh
   docker compose stop catalog
   docker run --rm -v railtally-public_catalog-data:/data alpine \
     sh -c 'set -e; d=/data/<saved folder>; test -f "$d"/catalog.sqlite; rm -f /data/catalog.sqlite.new /data/catalog.sqlite-wal.new; cp -a "$d"/catalog.sqlite /data/catalog.sqlite.new; if [ -f "$d"/catalog.sqlite-wal ]; then cp -a "$d"/catalog.sqlite-wal /data/catalog.sqlite-wal.new; chown 1000:1000 /data/catalog.sqlite-wal.new; fi; chown 1000:1000 /data/catalog.sqlite.new; k=/data/before-going-back-$(date +%Y%m%d-%H%M%S); mkdir "$k"; if [ -f /data/catalog.sqlite ]; then cp -a /data/catalog.sqlite "$k"/; fi; if [ -f /data/catalog.sqlite-wal ]; then cp -a /data/catalog.sqlite-wal "$k"/; fi; rm -f /data/catalog.sqlite-wal /data/catalog.sqlite-shm; mv /data/catalog.sqlite.new /data/catalog.sqlite; if [ -f /data/catalog.sqlite-wal.new ]; then mv /data/catalog.sqlite-wal.new /data/catalog.sqlite-wal; fi' \
     && docker compose start catalog
   ```

   It stops before touching anything if the folder has no saved database (a typo, or a restore onto an empty volume). The saved files are copied in under temporary names first, and the current database and its `-wal` are put aside in a new `before-going-back-<date>-<time>` folder; only then are the live files replaced. The saved `-wal` goes back with the database (it can hold the newest changes), and both files end up owned by user 1000, or the catalog couldn't write them. The catalog starts again only if every step worked. If a copy failed, nothing was replaced yet: start it with `docker compose start catalog` and check what went wrong. Delete the `before-going-back-…` folder once the catalog checks out.

   Tested 2026-12-14: the 03:08 UTC backup restored from the Backblaze B2 repository on the home machine (`restic restore <snapshot> --target /tmp/catalog-restore --include '*<backup file>'`, with the env file's settings and the B2 repository as `RESTIC_REPOSITORY`), checked with `PRAGMA integrity_check`, copied to the server (same SHA-256) and swapped in as above; the catalog started healthy on it.

## Demo visit counts

The demo counts how many visitors start it per day, by country and state/province. It keeps no addresses and no cities: just a count per place (`demo_visits`, docs/data-model.md). Places come from DB-IP's free city file (CC BY 4.0; the demo page credits it). The file lives only on this server, never in the image. Without it the counts still go up, as "(unknown)".

Once, then monthly by timer:

```sh
sudo cp /opt/railtally/deploy/systemd/geo-update.* /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now geo-update.timer
sudo systemctl start geo-update.service && journalctl -u geo-update -n 5   # fetch it now (about 130 MB)
```

To see the counts (default the last 30 days; `demo-stats 365` for a year):

```sh
docker compose exec demo node apps/server/src/main.ts demo-stats
```

## Monitoring

Point an uptime monitor (Uptime Kuma, healthchecks.io or similar, running somewhere other than this server) at:

| Check                     | Address                                                  | Healthy                                                                                                                             |
| ------------------------- | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Demo                      | `https://railtally.app/healthz`                          | HTTP 200 (503 while it starts or migrates)                                                                                          |
| Catalog                   | `https://catalog.railtally.app/healthz`                  | HTTP 200                                                                                                                            |
| Catalog lookup (optional) | `https://catalog.railtally.app/api/v1/products?q=hopper` | HTTP 200 and the word `products` (a keyword check). This catches a proxy or firewall that answers the lookup with a challenge page. |

Every 5 minutes is plenty; one check a minute is far below the per-address limits. Turn on the monitor's certificate expiry warning too, in case Caddy stops renewing.

## If the sites are attacked

Most trouble is one address or a few hammering a site. Work down this list and stop when it's calm.

1. **See what's happening.** `docker stats` shows which container is busy, and `docker compose logs --since 30m demo catalog caddy` shows errors. Nothing logs visitors' requests by default (privacy). To see which addresses are hammering, turn on Caddy's access log for a while: add a line `log` to the `(common)` block in the Caddyfile, reload (command in step 3), and read `docker compose logs -f caddy` (the `client_ip` field). Remove the line again afterwards. This is the "attack" exception on the privacy page: every request's address, time and page, kept with the other logs for 7 days.
2. **Tighten the limits.** In `.env`, for example:

   ```sh
   DEMO_PER_HOUR=3            # new demo sandboxes per visitor per hour (default 10)
   DEMO_MAX_SANDBOXES=50      # at once (default 200); when full, new visitors are told to try later
   DEMO_IDLE_MINUTES=30       # unused sandboxes go sooner (default 120)
   CATALOG_RATE_PER_MINUTE=20 # catalog requests per address per minute (default 60)
   ```

   Then `docker compose up -d`. Restarting keeps existing sandboxes and all catalog data. A RailTally install adding items one at a time stays well under 20 lookups a minute.
3. **Block an address or range.** Docker's published ports bypass `ufw`, so block in Caddy instead. Add to the `(common)` block in the Caddyfile:

   ```
   @blocked client_ip 203.0.113.7 198.51.100.0/24
   abort @blocked
   ```

   and reload with `docker compose exec caddy caddy reload --config /etc/caddy/Caddyfile`. Blocked visitors get their connection closed. Remove the lines when it's over.
4. **Take the demo off for a while** if it's the target: `docker compose stop demo` (railtally.app then shows an error; the catalog keeps working). `docker compose start demo` brings it back.
5. **Put Cloudflare in front** (below), for floods from many addresses that nothing on one server can absorb.

Afterwards, put the `.env` values back and run `docker compose up -d` again.

### Cloudflare (free plan), only if needed

Cloudflare sits between visitors and this server, absorbs floods and hides the server's address. Three things matter, or the RailTally catalog lookup breaks for every install:

1. **Move DNS:** add railtally.app to Cloudflare and change the nameservers at the registrar (takes up to a day the first time, minutes after that). Turn on the proxy (orange cloud) for `railtally.app`, `www` and `catalog`.
2. **Settings in the Cloudflare dashboard:**
   - **SSL/TLS: Full (strict).** Caddy keeps its own certificates.
   - **Always Use HTTPS: off.** Caddy already redirects, and it needs plain HTTP to renew certificates.
   - **Security → Bots → Bot Fight Mode: off.** RailTally installs look products up from their servers, not a browser, so Bot Fight Mode would answer them with a challenge page; the free plan can't exempt one address from it.
   - Never turn on **I'm Under Attack** for the whole site. To challenge browsers, use a WAF custom rule with **Managed Challenge** that leaves the API out, e.g. `(http.host eq "railtally.app") or (http.host eq "catalog.railtally.app" and not starts_with(http.request.uri.path, "/api/"))`.
   - Off: Web Analytics (automatic setup), Rocket Loader, Email Address Obfuscation. The sites promise no tracking, and the catalog pages block scripts anyway.
3. **Tell Caddy to trust Cloudflare**, or every visitor arrives with a Cloudflare address and they all share one rate limit. Add to the global block at the top of the Caddyfile (copy the current ranges from https://www.cloudflare.com/ips/, they change now and then):

   ```
   servers {
   	trusted_proxies static 173.245.48.0/20 103.21.244.0/22 103.22.200.0/22 103.31.4.0/22 141.101.64.0/18 108.162.192.0/18 190.93.240.0/20 188.114.96.0/20 197.234.240.0/22 198.41.128.0/17 162.158.0.0/15 104.16.0.0/13 104.24.0.0/14 172.64.0.0/13 131.0.72.0/22 2400:cb00::/32 2606:4700::/32 2803:f800::/32 2405:b500::/32 2405:8100::/32 2a06:98c0::/29 2c0f:f248::/32
   	client_ip_headers CF-Connecting-IP
   }
   ```

   Reload Caddy. The `header_up X-Forwarded-For {client_ip}` lines already in the Caddyfile then pass the real visitor address on to the demo and the catalog, and `client_ip` blocks (step 3 above) keep working.

Check it: the lookup monitor stays green, a lookup from a RailTally install works, and a few catalog searches in a browser go through without a challenge page. Also add a line to the catalog's and demo's privacy wording that traffic passes through Cloudflare, which sees it.

## Logs and troubleshooting

```sh
docker compose logs -f caddy      # certificate problems show here (DNS not pointing at the server yet?)
docker compose logs -f demo
docker compose logs -f catalog
```

The containers log to the system journal (`compose.yaml`), so `journalctl` sees them too. The privacy page (railtally.com/privacy.html) promises these logs go within 7 days: Caddy's error lines carry the visitor's address. That holds only with setup step 5 (journal kept 7 days, no copy in `/var/log/syslog`); change the privacy page in the same change if that ever changes. The page also states the catalog backup retention (`RESTIC_KEEP` and `KEEP_FILES` in `homelab/catalog-backup-pull.sh`, the B2 lifecycle): keep them in step. The firewall (`/var/log/ufw.log`) and SSH (`/var/log/auth.log`) logs keep addresses of blocked and sign-in attempts for 4 weeks (Ubuntu's logrotate default); the page says so too.

The demo never opens first-run setup and doesn't need an administrator. Its limits (sandboxes at once, idle time, maximum age, new sandboxes per visitor per hour) are in `.env`.
