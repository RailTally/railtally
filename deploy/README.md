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
git clone https://github.com/RailTally/railtally.git   # or copy just this deploy/ folder
cd railtally/deploy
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

- **Catalog:** every night it backs up its database into the `catalog-data` volume (14 kept) and writes the export. Those are on the same disk as the server, so copy `catalog-data` off the server regularly (roadmap L11 sets up the weekly copy and pushes the nightly export to a public repository). A manual backup any time: **Back up now** in `/admin`.
- **Demo:** nothing to keep. To start the demo completely fresh: `docker compose stop demo && docker compose rm -f demo && docker volume rm railtally-public_demo-data && docker compose up -d demo`.

## Logs and troubleshooting

```sh
docker compose logs -f caddy      # certificate problems show here (DNS not pointing at the server yet?)
docker compose logs -f demo
docker compose logs -f catalog
```

The demo never opens first-run setup and doesn't need an administrator. Its limits (sandboxes at once, idle time, maximum age, new sandboxes per visitor per hour) are in `.env`.
