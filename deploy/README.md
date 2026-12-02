# Public servers: demo and community catalog

How the public demo at **railtally.app** and the community catalog at **catalog.railtally.app** run, on one small VPS (about 1 GB of memory and 20 GB of disk is plenty). This is for the RailTally project's own servers. To run RailTally for your collection, see the main [README](../README.md) instead.

| Service   | Address                       | What it is                                                                                     |
| --------- | ----------------------------- | ---------------------------------------------------------------------------------------------- |
| `caddy`   | ports 80 and 443              | HTTPS certificates (Let's Encrypt, renewed automatically) and the front door                   |
| `demo`    | https://railtally.app         | RailTally with `RAILTALLY_DEMO`: each visitor gets a private sandbox, deleted when left unused |
| `catalog` | https://catalog.railtally.app | The community product catalog: search API, nightly export, admin at `/admin`                   |

Only Caddy is reachable from the internet. The demo and the catalog sit on a private Docker network and trust forwarded visitor addresses only from it.

## 1. The server (once)

On a fresh Ubuntu 24.04 (or Debian 12) VPS, as root, then as your own user:

1. **Your own user with SSH keys, no password logins.** Create a user, add your public key to `~/.ssh/authorized_keys`, then in `/etc/ssh/sshd_config` set `PasswordAuthentication no` and `PermitRootLogin no`, and `systemctl restart ssh`. Check you can still log in from a second terminal before closing the first.
2. **Firewall:** `ufw allow OpenSSH && ufw allow 80/tcp && ufw allow 443 && ufw enable`. (Docker publishes only Caddy's ports; the demo and catalog aren't published, so ufw's usual Docker caveat doesn't open anything else.)
3. **Automatic security updates:** `apt install unattended-upgrades && dpkg-reconfigure -plow unattended-upgrades`.
4. **Docker** from Docker's own repository (Engine + Compose plugin): https://docs.docker.com/engine/install/ubuntu/ , then add your user to the `docker` group and log in again.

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

**While the repository is private** the images need a sign-in first: make a GitHub token with only `read:packages`, then `docker login ghcr.io -u <github user>` and paste it as the password. Once the repository and images are public, this step goes away.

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

`RAILTALLY_VERSION` pins `major.minor` (e.g. `0.5`), so this picks up patch releases. For a new minor version, change it in `.env` first. The demo needs no backup (sandboxes are temporary); the catalog keeps its data across updates in the `catalog-data` volume.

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

1. An SSH key for the pull (`ssh-keygen -t ed25519 -f ~/.ssh/catalog-backup -N ""`); its `.pub` goes into the server's `catalog-backup` account (step 3 above). Connect once by hand to accept the server's host key and check the restriction works: `rsync -e "ssh -i ~/.ssh/catalog-backup" catalog-backup@<server>: /tmp/x/` (it copies only `catalog-*.sqlite` files; delete `/tmp/x` afterwards).
2. A Backblaze B2 bucket (private), and an application key limited to that bucket.
3. A restic password: `openssl rand -base64 32 | sudo tee /etc/railtally/restic-password` (mode 600). **Save it in your password manager too**; without it nobody can read the backups, including you.
4. Copy `homelab/catalog-backup.env.example` to `/etc/railtally/catalog-backup.env` (mode 600) and fill it in. Copy the script to `/usr/local/bin/`, the `.service` (set `User=`) and `.timer` to `/etc/systemd/system/`, then `systemctl daemon-reload && systemctl enable --now catalog-backup.timer`.

### Restoring the catalog

1. Pick a backup: the newest in the home machine's `pulled/` folder, or from restic (`restic snapshots`, then `restic restore latest --target /tmp/restore`).
2. Copy it to the server (e.g. `scp` into `/opt/railtally/deploy/`), then from that folder:

   ```sh
   docker compose stop catalog
   docker run --rm -v railtally-public_catalog-data:/data -v "$PWD":/r alpine \
     sh -c 'cp /data/catalog.sqlite /data/catalog-before-restore.sqlite; rm -f /data/catalog.sqlite-wal /data/catalog.sqlite-shm; cp /r/<backup file> /data/catalog.sqlite; chown 1000:1000 /data/catalog.sqlite'
   docker compose start catalog
   ```

   The old `-wal`/`-shm` files must go, or SQLite would replay stale changes onto the restored copy; `1000` is the `node` user the catalog runs as. Check `/admin`, then delete the backup file from `deploy/`.

## Logs and troubleshooting

```sh
docker compose logs -f caddy      # certificate problems show here (DNS not pointing at the server yet?)
docker compose logs -f demo
docker compose logs -f catalog
```

The demo never opens first-run setup and doesn't need an administrator. Its limits (sandboxes at once, idle time, maximum age, new sandboxes per visitor per hour) are in `.env`.
