# Collections, people and accounts

## More than one collection

Keep separate collections, for example one per scale, or your own next to a club's. Each has its own items, lists, settings and people.

- **Account menu → New collection…** Name it, choose Personal or Club, its currency and units, and its lists: the **starter lists** (built-in makers, road names, scales…) or a **copy** of one of your collections' lists with your own edits.
- Switch between collections in the header.

## People and roles

Share a collection, for example a club's. In **Settings → People**:

| Role       | Can                                                |
| ---------- | -------------------------------------------------- |
| **Owner**  | Everything, including people and deleting for good |
| **Editor** | Add and change items, orders and lists             |
| **Viewer** | Look only                                          |

Owners change roles, remove people, **make an invite link** (editor or viewer; it works once, for 7 days, and can be cancelled) or, if they are also an administrator, **add someone who already has an account** (only administrators see the list of accounts). Anyone can leave a collection. Leaving and removing someone ask first: coming back needs a new invite. A collection always keeps at least one owner.

The invite link opens a page saying who invited you and with what role. Signed in: **Join**. Not signed in: continue with single sign-on, sign in, or create an account.

## Item owners (clubs)

In a club collection, record who owns each item, for members who bring their own equipment. Owners don't need an account. Pick the **Owner** on the item form (type a new name to add one), filter the items list by owner, and manage the names in **Settings → People → Item owners**. No owner means the collection owns it.

## Accounts and administrators

Administrators look after the whole install: backups, online lookups, accounts and the reset. The first account is one; there can be several, and never fewer than one.

In **Settings → Admin → Accounts** an administrator can:

- **Create an account** with a temporary password (and optionally add it to a collection). The person picks their own password at first sign-in.
- **Set a temporary password** for someone who forgot theirs (it signs them out everywhere). Until they pick their own, they can't link another way to sign in.
- Make someone an **administrator**, or not.

Everyone can change their password in **Settings → Account**, turn on **two-step sign-in** there (a 6-digit code from an authenticator app after the password, with ten one-time recovery codes for a lost phone; see [Reaching RailTally from outside](./outside-access)), and see **Signed-in browsers** with a sign-out button for each and for all the others. A temporary password set by an administrator turns two-step sign-in off for that person, as the way back in after a lost phone. The name is set when the account is made (from the invite, the first sign-in through single sign-on, or by an administrator) and can't be changed afterwards. Passwords need 10 to 1024 characters, also when you make an account from an invite link.

## Sign-in settings

![Settings → Admin → Sign-in](/screenshots/sign-in-settings.webp){.shot}

In **Settings → Admin → Sign-in** an administrator chooses how people sign in, with no server settings to edit:

- **Password sign-in** on or off, and how many days people **stay signed in**.
- **Single sign-on** with an account you already have elsewhere (Authelia, Authentik, Keycloak, Pocket ID, Google…).
  - First add RailTally at your provider as an OpenID Connect app and give it the **redirect address** shown under the form.
  - Then fill in the button name, issuer URL, client ID and client secret (or tick **Public client** if the provider gave you no secret), and **Save details**.
  - Pasting the provider's discovery address (ending in `/.well-known/openid-configuration`) is fine: RailTally keeps the part before it. Pasting the discovery address of the provider you already use needs no new test as long as what's left is exactly the saved issuer URL (a trailing `/` counts as a difference).
  - The secret is never shown again; leave the box empty to keep it. Switching to another provider or client ID needs that client's secret.
- Step-by-step setup for Authentik, Pocket ID and Keycloak is on [Single sign-on providers](./single-sign-on).
- **Test sign-in** signs you in at the provider once. When it works, your account there is linked to you and you can turn on **Offer single sign-on on the sign-in page**.

::: tip You can't lock yourself out
Single sign-on is only offered after a test with exactly the saved details at this RailTally's address; changing them, changing the address, or restoring a backup from another RailTally turns it off until you test again. RailTally also refuses to turn every sign-in method off, or to turn passwords off before your own single sign-on account is linked. Anyone else who only has a password can't sign in once passwords are off, so check **Accounts** first.
:::

## Opening without signing in

![Settings → Admin → Sign-in → Open without signing in](/screenshots/open-without-sign-in.webp){.shot}

At the bottom of **Settings → Admin → Sign-in**, **Open without signing in** lets RailTally open straight to your collection as the account you pick under **Open as**, with no password to type.

- **In the desktop app** it's on from the start, unless you ticked **Ask for a password when RailTally opens** during setup. It only works in the app's own window: another browser or program on the same computer still has to sign in.
- **On a server** (Docker) it's off until you turn it on, and then it applies to everyone who can open RailTally's address. Signing in with a password is recommended; skip it only on a home network you trust, and never on a server that can be reached from the internet. It only works under the server's own address, `localhost` or a plain IP address (like `192.168.1.20`), not under another name pointed at the server.

When RailTally opened without signing in, the account menu says **Sign in as someone else** instead of Sign out: anyone else in the house can still sign in with their own password. To turn it off, or to switch it to another account, you need another way in first, such as a password (add one in **Settings → Account → Ways to sign in**). An account that still has a temporary password can't be chosen until its owner picks their own.

A few more things to know:

- **Invite links** ignore it: whoever opens the link makes their own account or signs in.
- **Backups** keep it only on the same kind of install: restore a desktop app backup onto a server (or the other way round) and it's off there until you turn it on.
- **Behind a reverse proxy**, have the proxy pass the address people typed (the `Host` header; Caddy does this by default, nginx needs `proxy_set_header Host $host;`). Otherwise every request looks like it came to `127.0.0.1` and would open without signing in. When the proxy also sends `X-Forwarded-Host` (and it's listed in `RAILTALLY_TRUSTED_PROXIES`), every address in it must be one of the allowed ones too, or RailTally asks for a sign-in.

If your server's environment variables set the sign-in methods (`RAILTALLY_AUTH_MODES`, `RAILTALLY_OIDC_…`) or the session length (`RAILTALLY_SESSION_DAYS`), those parts show as locked here and only change there. Several single sign-on providers, or signing in through a reverse proxy, also need environment variables.
