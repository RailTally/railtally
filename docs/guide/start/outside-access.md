# Reaching RailTally from outside

By default RailTally is for your home network. This page is for when you want to open it from a store, a train show or anywhere else: to look up what you already own before you buy, check a price, or scan a barcode.

Your collection holds what you paid, serial numbers and receipts, so it's worth setting this up carefully. You have two ways in. Pick one.

## Which way should I use?

|                                          | **A VPN** (Tailscale, WireGuard)                                           | **HTTPS on the internet** (a reverse proxy)                                                    |
| ---------------------------------------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Who can even see the sign-in page        | Only your own devices                                                      | Anyone on the internet                                                                         |
| Setup                                    | Install the VPN app on the server (or your home network) and on your phone | A domain name, a certificate and a reverse proxy such as Caddy, Traefik or Nginx Proxy Manager |
| Safest for a private collection          | **Yes**                                                                    | Only with the steps below                                                                      |
| Works on a phone with no VPN app running | No                                                                         | Yes                                                                                            |

**If you can, use a VPN.** Nobody can try your password if they can't reach the page. The [Tailscale steps](./install#with-tailscale-no-certificate-to-set-up) in the install guide need no certificate for the Windows app. For Docker, put Tailscale (or WireGuard) on the machine that runs RailTally and open it at its tailnet address.

If you want to open RailTally on any phone or browser, with nothing installed, use the second way and follow the checklist below.

## Checklist before you open it to the internet

### 1. Use HTTPS, with your real address

- Put a reverse proxy in front of RailTally and let it provide the certificate.
- Set `RAILTALLY_PUBLIC_URL` to the address people type, starting with `https://`. RailTally then marks its cookies secure.
- Have the proxy pass the address people typed (the `Host` header). Caddy does this by itself; nginx needs `proxy_set_header Host $host;`.

A small Caddy example (use your own name):

```
trains.example.org {
	reverse_proxy 127.0.0.1:8080
}
```

### 2. Let only the proxy reach RailTally

- If the proxy runs on the same machine, publish RailTally's port to that machine only: `"127.0.0.1:8080:8080"` instead of `"8080:8080"` in your compose file. Otherwise anyone who can reach the machine skips the proxy.
- Forward only ports 80 and 443 (to the proxy) on your router. Never forward RailTally's own port.
- Set `RAILTALLY_TRUSTED_PROXIES` to the proxy's own address, and nothing wider. A whole range such as `10.0.0.0/8` lets any machine in it pretend to be your proxy.

### 3. Turn on two-step sign-in

A password alone is the only thing between the internet and your collection, so add a second step.

In **Settings → Account → Two-step sign-in**:

1. Choose **Set up two-step sign-in** and type your password.
2. Scan the QR code with an authenticator app (Aegis, Authy, 1Password, Google Authenticator, Microsoft Authenticator…), or type the key into the app.
3. Type the 6-digit code the app shows.
4. **Save the ten recovery codes** somewhere safe, such as a password manager. Each works once if you lose your phone. They are shown only this one time.

![Setting up two-step sign-in: scan the code with an authenticator app](/screenshots/two-step-setup.webp){.shot}

From then on, signing in asks for your password and then the code. Turning it on signs your other browsers out.

Each person who signs in with a password sets up their own. Administrators matter most.

**If you lose your phone and your recovery codes:** another administrator can set you a temporary password (Settings → Admin → Accounts). If you're the only one, run `node apps/server/src/main.ts reset-password <username>` on the server (with Docker, inside the container). Either way, two-step sign-in is turned off for that account, and you can set it up again.

### 4. Or let your identity provider do it

If you already run Authelia, Authentik, Pocket ID or similar, use [single sign-on](./single-sign-on) and turn on the second step there. Then switch **Password sign-in** off in **Settings → Admin → Sign-in**, so a password page isn't a weaker second door. Two-step sign-in in RailTally is for password sign-ins only: single sign-on and a proxy's login have their own second step at the provider.

### 5. Look at the Security check

**Settings → Admin → Security check** reads your settings and tells you in plain words what's worth fixing: an address that isn't HTTPS, a trusted-proxy range that's too wide, administrators without a second step, password sign-in left on beside single sign-on, "Open without signing in" switched on for the network, and access tokens that never expire. It can't see your router or firewall, so it can't say whether a port is open; use the checklist above for that.

![Settings → Admin → Security check](/screenshots/security-check.webp){.shot}

### 6. Tidy up access

- **Signed-in browsers** (Settings → Account) lists everywhere you're signed in. Sign out any you don't recognise, or **Sign out all other browsers** after using a borrowed computer.
  ![Settings → Account → Signed-in browsers](/screenshots/signed-in-browsers.webp){.shot}

- Revoke [API tokens](../assistants/) you don't use. For ones you keep, give them an expiry and the narrowest permission. Claude's access (MCP) needs only a read or draft token. If you don't want it reachable from outside, have your proxy serve only the pages people use and leave `/mcp` out.
- Don't tick **Open without signing in** (Settings → Admin → Sign-in) on anything reachable from the internet.

### 7. Keep it updated and backed up

Fixes go into the latest release, so [update](./install#updating) when a new version comes out. Keep the automatic backups going, and copy them somewhere that isn't the same machine.

## At the store

- Open your address on your phone and sign in. Add it to the home screen if you like (Account menu → **Install on this device**).
- Search the **Items** list to see what you already own before you buy.
- Barcode scanning with the camera needs HTTPS, which you now have.
- For a place with no signal at all, [prepare an offline copy](../show/) before you go. Remote access doesn't replace it: it needs a connection.

## If something looks wrong

- **Locked out after too many tries.** Sign-in attempts are limited per address (10 wrong tries, then a 15-minute wait). Wait, then try again.
- **The code is always wrong.** Check your phone's clock is set automatically. Codes only last 30 seconds.
- **Everyone shows up with the same address** in the server's log. Set `RAILTALLY_TRUSTED_PROXIES` to your proxy's address, and make sure the proxy sends `X-Forwarded-For`.
