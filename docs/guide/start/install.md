# Install

RailTally runs as one Docker container with one database file. Anything that runs Docker works: a home server, a NAS, a small cloud server, or your own computer.

::: tip Just looking?
Try the [public demo](https://railtally.app) first: you get your own copy of a sample collection, nothing to install.
:::

## Quick start

**New to Docker?** Install it first: [Docker Desktop](https://docs.docker.com/get-started/get-docker/) for Windows and Mac, or [Docker Engine](https://docs.docker.com/engine/install/) for a Linux server. You don't need to download RailTally itself: the command below fetches it. Run it in a terminal (PowerShell on Windows, Terminal on Mac):

```sh
docker run -d --name railtally -p 8080:8080 -v railtally-data:/data --restart unless-stopped ghcr.io/railtally/railtally:0.5
```

Then open `http://localhost:8080` in a browser (or `http://<your server>:8080` from another computer) and follow [First run](./first-run).

- **`-v railtally-data:/data`** keeps your collection (the database, photos, receipts and backups) in a Docker volume, so it survives updates. Keep it on the server's own disk: RailTally refuses network shares and cloud-sync folders, because the database can be damaged on them.
- **`:0.5`** follows bug-fix releases of 0.5. A new minor version (0.6) may change things, so you move to it on purpose.

## With Docker Compose

```yaml
services:
  railtally:
    image: ghcr.io/railtally/railtally:0.5
    restart: unless-stopped
    ports:
      - "8080:8080"
    environment:
      RAILTALLY_PUBLIC_URL: https://railtally.example.com # the address people type
    volumes:
      - railtally-data:/data
volumes:
  railtally-data:
```

## The address you use

Set `RAILTALLY_PUBLIC_URL` to the address people use in their browser. For your phone's camera (barcode scanning), installing RailTally as an app, and the offline copy for shows, the address needs **HTTPS**, which a reverse proxy such as Caddy, Traefik or Nginx Proxy Manager provides. Behind a reverse proxy, also set `RAILTALLY_TRUSTED_PROXIES` to the proxy's address, so sign-in limits count each visitor separately.

All settings, sign-in methods (passwords, single sign-on, a proxy's login) and backups are described in the [server README](https://github.com/RailTally/railtally/blob/main/apps/server/README.md).

## Updating

Your collection lives in the volume (or folder) mounted at `/data`, not in the container. Updating replaces the container with a new one made from the new version and leaves `/data` alone. RailTally backs up its database before changing it for a new version, and the health check stays "starting" until that has finished.

### With Docker Compose

In the folder with your `compose.yaml` (or `docker-compose.yml`):

```sh
docker compose pull
docker compose up -d
```

`pull` downloads the newest 0.5 release, and `up -d` replaces the container only if the version changed. Your settings stay in the file, so nothing else is needed. If you change settings now and then, Compose is the easier way to run RailTally.

### With docker run

A container never switches to a newer version on its own, even after a restart, so you download the new version, remove the old container and start a new one:

```sh
docker pull ghcr.io/railtally/railtally:0.5
docker stop railtally
docker rm railtally
```

Then run **your own** `docker run` command again, exactly as you first started RailTally: the same port, the same `-v` volume or folder, and every `-e` setting you added. If you used the quick start above unchanged, that's the quick start command. `docker run` reuses the version you just pulled instead of downloading it again.

::: warning Use the same volume and settings
If the new container gets a different `-v`, it starts with an empty collection and shows the setup page. Your data is still in the old volume or folder: remove the new container and start it again with the right `-v`. If you leave out an `-e` setting (your public address or single sign-on, for example), that setting is simply missing until you add it back.
:::

### Moving to a new minor version

To hear about new releases without watching GitHub, an administrator can turn on [Check for new RailTally releases](../settings#checking-for-new-releases).

`:0.5` follows bug-fix releases of 0.5 (0.5.1, 0.5.2…). For 0.6, read its release notes, then change `0.5` to `0.6` in your `compose.yaml` or `docker run` command and update as above.
