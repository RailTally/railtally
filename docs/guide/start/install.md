# Install

There are two ways to run RailTally. Both run the same RailTally, with the same screens and rules:

- **[The Windows app](#windows-app)**: a program on your PC, no Docker or server needed. Phones and other computers on your home network can open it too, once you [turn that on](#phones-and-other-computers).
- **[Docker](#quick-start)**: one container with one database file, on a home server, a NAS, a small cloud server or your own computer. Use this to run it without a PC switched on, and, behind HTTPS or a VPN you set up, to reach your collection away from home.

A collection can move from one to the other later with a [backup archive](../safety/#backups).

::: info Pick your install

- **A Windows PC, no server:** go to the [Windows app](#windows-app).
- **A phone or another computer on your home network, with the Windows app:** go to [Phones and other computers](#phones-and-other-computers).
- **Docker, a NAS, a home server or a cloud server:** go to the [Quick start](#quick-start).
- **Already running RailTally:** Windows app users download the new installer and run it over the old one (see [Windows app](#windows-app)). Docker users go to [Updating](#updating).
  :::

::: tip Just looking?
Try the [public demo](https://railtally.app) first: you get your own copy of a sample collection, nothing to install.
:::

## Windows app

Download `RailTally-Setup-<version>.exe` from the [latest release on GitHub](https://github.com/RailTally/railtally/releases/latest) (Windows 10 or 11, 64-bit x64; there's no Arm build yet) and run it. It installs for your Windows user only, with Start menu and desktop shortcuts; you can change the install folder.

To check the download, compare its SHA-256 with the one in the release notes (and in the `.sha256` file beside it): in PowerShell, `Get-FileHash .\RailTally-Setup-<version>.exe`.

::: warning "Windows protected your PC"
The installer isn't code-signed yet (signing costs money; a Microsoft Store version is planned). Windows may warn that it's an unrecognized app: choose **More info**, then **Run anyway**.
:::

The first start asks where to keep your collection: **Documents\RailTally** is suggested (a RailTally folder in your user folder instead, when OneDrive syncs Documents or you have moved Documents out of your user folder), or **Choose another folder…**.

- The folder must be on this computer. Dropbox, OneDrive, Google Drive, iCloud, Synology Drive and other synced folders, network folders and mapped network drives (Z: and the like) are refused, because a synced database can get damaged (copy backup archives there instead). Box Drive and MEGA folders aren't spotted by name, so don't choose those either.
- A folder outside your user folder can usually be opened by other accounts on the computer, so RailTally asks you to confirm one. See [Who can see your data](../safety/who-can-see).
- Then [First run](./first-run) appears in the app's window, without the setup token.
- A password is optional. Unless you tick **Ask for a password when RailTally opens**, the app opens straight to your collection.
- Press **Alt** to show the window's menu. **Help → Open the log folder** opens the server's log (useful for a bug report: it can show your collection's folder path, and a setup token before first run is done, so check it before sharing). **Help → Open the collection's folder** opens where your collection is kept. The log keeps itself under about 5 MB, with one older copy (`server.log.old`).

### Phones and other computers

The Windows app can let your phone and other computers on the same home network open your collection in their web browser, with everything the phone app does: scanning barcodes with the camera, installing RailTally on the home screen and keeping an offline copy for train shows. In the app, go to **Settings → Admin → Phones and other devices** and turn on **Serve to my network**:

1. RailTally shows a QR code and the address it opens, such as `http://192.168.1.50:47818/phone-setup`.
2. On your phone (on the same Wi-Fi), scan the code with the camera or type the address into the browser. A short setup page opens.
3. Follow it once on each phone (it shows the steps for iPhone, Android or a computer):
   - Download RailTally's certificate.
   - Compare its fingerprint with the one Settings shows on your PC. They must match exactly. On iPhone and computers you see it before trusting the certificate; Android shows it only once it's installed, so check straight away and remove it at once if it doesn't match.
   - Trust it, then tap **Open RailTally securely**.
4. Sign in with your username and password. Then add RailTally to the home screen if you like (iPhone: Share → Add to Home Screen; Android: ⋮ → Install app).

The first time, Windows may ask whether to let **Node.js** (part of RailTally) use the network: tick **Private networks** and choose **Allow**. If you said no, allow it in Windows Security → Firewall & network protection → Allow an app through firewall.

**Why a certificate?** Phones only allow the live camera, installing and the offline copy on a secure (HTTPS) address, and a secure address needs a certificate the phone trusts. There's no public name for your PC to get one for, so RailTally makes its own, once, and the phone trusts it.

- That certificate can only vouch for home network addresses (such as 192.168.x.x), never for a real website, so trusting it doesn't let anyone fake your bank's site.
- The setup page has you compare its fingerprint on the phone with the one Settings shows on your PC. They must match exactly, so nobody else on the network can slip in their own certificate.
- iPhones and computers show the fingerprint before you trust it. Android shows it only once it's installed, so check it straight away and remove it if it doesn't match.
- Don't want to install a certificate? [Tailscale](#with-tailscale-no-certificate-to-set-up) needs none.

- Phones and other computers always sign in with a password, even when the app opens without one on your PC, so add a password first (Settings → Account).
- Only the app on the PC can turn it on or off. It stays on (with the same address) until you turn it off.
- Devices on your home network can reach it, and so can a phone on a VPN to your home (WireGuard, Tailscale). Connections straight from the internet (a router port forward) are refused. To open your collection from anywhere without a VPN, run RailTally with [Docker](#quick-start) behind HTTPS instead.
- The installed app on the phone belongs to the address it was installed from. If your router gives the PC a different address later, open the new one and install again; giving the PC a fixed address in your router avoids that.
- Resetting RailTally or restoring a backup keeps the certificate, so phones don't need setting up again; it turns the switch off after a reset.

#### With Tailscale: no certificate to set up

If your PC and phone are on the same [Tailscale](https://tailscale.com) network (tailnet), phones on it can skip the certificate steps, and it works wherever the phone is connected to your tailnet:

1. In the Tailscale admin console, turn on **HTTPS certificates** for your tailnet (DNS page).
2. In RailTally, turn on **Use Tailscale's certificate** under **Phones and other devices → Tailscale**. RailTally asks Tailscale for the certificate in the background; the first one can take a minute or two.
3. A second QR code appears, for an address such as `https://your-pc.your-tailnet.ts.net:47819`. Open it on a phone connected to Tailscale and sign in. Nothing to download or trust.

Good to know:

- Tailscale gets the certificate from Let's Encrypt, which records your PC's tailnet name in public certificate logs. That's why it's a separate switch.
- RailTally renews it once a day and checks Tailscale every minute. If Tailscale disconnects, HTTPS is turned off for the tailnet, the PC is renamed or Tailscale is uninstalled, the Tailscale address and its QR code go away until things are back, and Settings says why. If Tailscale wasn't connected yet, RailTally keeps trying.
- After uninstalling Tailscale you can still turn the switch off in Settings.

::: info Not yet from the phone
Single sign-on doesn't work from the phone yet: sign in there with a password.
:::

**Updating:** download the new installer and run it over the old one. Your collection stays in its folder, and RailTally backs it up before changing it for the new version. An administrator can turn on [Check for new RailTally releases](../settings#checking-for-new-releases) to hear about new versions (in the Windows app, the notice says which installer to download).

**Uninstalling** (Windows Settings → Apps) removes the program and never your collection's folder.

## Quick start

**New to Docker?** Install it first: [Docker Desktop](https://docs.docker.com/get-started/get-docker/) for Windows and Mac, or [Docker Engine](https://docs.docker.com/engine/install/) for a Linux server. You don't need to download RailTally itself: the command below fetches it. Run it in a terminal (PowerShell on Windows, Terminal on Mac):

```sh
docker run -d --pull=always --name railtally -p 8080:8080 -v railtally-data:/data --restart unless-stopped ghcr.io/railtally/railtally:latest
```

Then open `http://localhost:8080` in a browser (or `http://<your server>:8080` from another computer) and follow [First run](./first-run). The setup page asks for a one-time setup token: run `docker logs railtally` and copy it from the line that says first-run setup token.

- **`-v railtally-data:/data`** keeps your collection (the database, photos, receipts and backups) in a Docker volume, so it survives updates. Keep it on the server's own disk: RailTally refuses network shares and cloud-sync folders, because the database can be damaged on them. The files aren't encrypted: see [Who can see your data](../safety/who-can-see).
- **`:latest`** is always the newest release, so each update brings you the newest version. To choose when you move to a new minor version instead, use a version tag such as `:0.8` (see [Moving to a new minor version](#moving-to-a-new-minor-version)).

## With Docker Compose

```yaml
services:
  railtally:
    image: ghcr.io/railtally/railtally:latest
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

Set `RAILTALLY_PUBLIC_URL` to the address people use in their browser. For your phone's camera (barcode scanning), installing RailTally as an app, and the offline copy for shows, the address needs **HTTPS**, which a reverse proxy such as Caddy, Traefik or Nginx Proxy Manager provides. Behind a reverse proxy, also set `RAILTALLY_TRUSTED_PROXIES` to the proxy's address, so sign-in limits count each visitor separately. Planning to open RailTally to the internet? Read [Reaching RailTally from outside](./outside-access) first.

All settings, sign-in methods (passwords, single sign-on, a proxy's login) and backups are described in the [server README](https://github.com/RailTally/railtally/blob/main/apps/server/README.md).

## Updating

Your collection lives in the volume (or folder) mounted at `/data`, not in the container. Updating replaces the container with a new one made from the new version and leaves `/data` alone. RailTally backs up its database before changing it for a new version, and the health check stays "starting" until that has finished.

### With Docker Compose

In the folder with your `compose.yaml` (or `docker-compose.yml`):

```sh
docker compose pull
docker compose up -d
```

`pull` downloads the newest release for the tag in your file (`:latest` gets the newest release; a version tag such as `:0.8` gets the newest 0.8.x), and `up -d` replaces the container only if the version changed. Your settings stay in the file, so nothing else is needed. If you change settings now and then, Compose is the easier way to run RailTally.

### With docker run

A container never switches to a newer version on its own, even after a restart, so you download the new version, remove the old container and start a new one:

```sh
docker pull ghcr.io/railtally/railtally:latest
docker stop railtally
docker rm railtally
```

(Use the tag in your own command. On a version tag such as `:0.7`? See [Moving to a new minor version](#moving-to-a-new-minor-version).)

Then run **your own** `docker run` command again, exactly as you first started RailTally: the same port, the same `-v` volume or folder, and every `-e` setting you added. If you used the quick start above, that's the quick start command without `--pull=always`: leave it out here, so `docker run` uses the version you just pulled instead of downloading it again (and still starts if GitHub's image registry is unreachable by then).

::: warning Use the same volume and settings
If the new container gets a different `-v`, it starts with an empty collection and shows the setup page. Your data is still in the old volume or folder: remove the new container and start it again with the right `-v`. If you leave out an `-e` setting (your public address or single sign-on, for example), that setting is simply missing until you add it back.
:::

### Moving to a new minor version

To hear about new releases without watching GitHub, an administrator can turn on [Check for new RailTally releases](../settings#checking-for-new-releases).

With `:latest`, updating as above already moves you to each new version; read its release notes first. A version tag such as `:0.7` follows bug-fix releases of 0.7 (0.7.1, 0.7.2…) and never moves to the next minor version on its own. To move up (from `:0.7` to `:0.8`, for example), read the new version's release notes, then change `0.7` to `0.8` in your `compose.yaml` or `docker run` command, keeping the same volume and settings, and update as above. Later versions work the same way (`0.8` → `0.9`). Or switch the tag to `:latest` and stop changing it.
