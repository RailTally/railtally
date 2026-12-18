# First run and signing in

## Setting up

The first visit opens the setup page. It creates the **administrator account** and your **first collection**:

1. Sign in the way your server is set up: a username and password, single sign-on (for example Authelia, Authentik, Pocket ID or Google), or your reverse proxy's login.
2. Name the collection and pick its **currency** and **units** (metric or imperial). The page guesses both from your time zone and browser language; you can change them now or later in Settings.
3. Pick the **regions you model**. RailTally loads the built-in railroads and locomotive models for those regions. You can add more later.
4. Optionally, turn on the **online lookups**. Each one has your server ask a website on the internet, so they all stay off unless you tick them; you can change them later in **Settings → Admin → Online lookups**:
   - **Look up road names on Wikidata** adds a Look up button when you edit a road name.
   - **Look up products in the community catalog** finds products in the [community catalog](../lists/catalog) by number, barcode or name when adding an item. Under it, **Allow sending products to the community catalog** lets people send it products it doesn't have yet.
   - **Check for new RailTally releases** asks GitHub once a day whether there's a newer RailTally, and shows administrators a note in the sidebar when there is.
5. When the page says **Setup is complete**, press **Open RailTally** to go to your new collection.

::: info Setup token
So nobody else can claim a fresh install, setup asks for a one-time **setup token** that RailTally prints in its log when it starts with no users. For Docker, run `docker logs railtally` and copy it from the line that says first-run setup token. Restarting RailTally makes a new one. (On a network only you use, an administrator can instead open setup without a token for a few minutes after each start: `RAILTALLY_SETUP_WINDOW_MINUTES`, see the server README.)

The [Windows app](./install#windows-app) works differently: setup in the app's own window never needs a token, and the password is optional: unless you tick **Ask for a password when RailTally opens**, the app opens straight to your collection (see [Opening without signing in](./people#opening-without-signing-in)). Any other browser on the computer always needs the token, printed in `%APPDATA%\RailTally\logs\server.log` (not your collection folder).
:::

## Signing in

![The sign-in page](/screenshots/login.webp){.shot}

The sign-in page shows a button per single sign-on provider and, when passwords are on, a username and password form. After ten wrong passwords from one place, sign-in waits 15 minutes.

**Forgot your password?** RailTally never sends email, so there's no reset link: ask an administrator to set a temporary password for you. An administrator who is locked out runs `reset-password` on the server (see the server README); it can also give an administrator who has no password yet one.

## More than one way to sign in

One account can have several ways to sign in: a password, one or more single sign-on providers, or the proxy's login. Manage them in **Settings → Account → Ways to sign in**:

- **Link** a provider: you sign in there and come back with it linked.
- **Add a password** if you don't have one.
- **Remove** a method (not your last working one; removing one signs you out on your other devices).

If you press "Continue with Google" and that Google account isn't linked to anyone, the sign-in page offers to link it: sign in with your RailTally username and password and it's linked in the same step. RailTally never matches accounts up by email address.
