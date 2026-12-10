# Single sign-on providers

RailTally can sign people in with an account they already have on a single sign-on provider that speaks OpenID Connect. This page walks through three popular self-hosted ones. Each was tested end to end with RailTally: Test sign-in, turning it on, then signing in with the button on the sign-in page.

| Provider                | Version tested |
| ----------------------- | -------------- |
| [Authentik](#authentik) | 2026.11.0      |
| [Pocket ID](#pocket-id) | 2.19.3         |
| [Keycloak](#keycloak)   | 26.8.2         |

Other OpenID Connect providers (Authelia, Zitadel, Kanidm, Google…) follow the same pattern. We haven't tested them ourselves yet.

## Before you start

- **Your provider must use https.** RailTally refuses a provider at a plain `http://` address, because sign-in details would cross your network unencrypted.
- **RailTally needs to know its own address.** Open **Settings → Admin → Sign-in → Set up single sign-on**. Under the form, RailTally shows the **redirect address to give your provider**, such as `https://railtally.example.com/auth/oidc/callback`. Copy it with the button next to it. If it shows the wrong address, set `RAILTALLY_PUBLIC_URL` (see the [server README](https://github.com/RailTally/railtally/blob/main/apps/server/README.md)).
- At the provider you create an app (called a _client_ or _application_) for RailTally. You come back with three things: the **issuer URL**, a **client ID** and a **client secret**.

Then, in RailTally:

1. Fill in a **button name** (shown on the sign-in page, e.g. "Home login"), the **issuer URL**, the **client ID** and the **client secret**, and press **Save details**.
2. Press **Test sign-in** and sign in at the provider. When it works, RailTally says so, and your account there is linked to your RailTally account.
3. Turn on **Offer single sign-on on the sign-in page**.

See [Sign-in settings](./people#sign-in-settings) for what each setting does and how RailTally keeps you from locking yourself out.

## Authentik

1. In the Authentik admin interface, go to **Applications → Applications**, open the **New Application** menu and choose **with New Provider…**.
2. **Application:** give it a name (`RailTally`) and a slug (`railtally`). The slug becomes part of the issuer URL.
3. **Choose a Provider:** pick **OAuth2/OpenID Provider**.
4. **Configure Provider:**
   - **Authorization flow:** the default one is fine (`default-provider-authorization-implicit-consent` skips the "allow this app?" question).
   - **Client Type:** **Confidential**.
   - **Grant Types:** leave **Authorization Code** ticked. RailTally uses only that one, so you can untick the others.
   - **Redirect URIs/Origins:** **Add entry**, keep the mode **Strict**, and paste RailTally's redirect address.
   - Copy the **Client ID** and **Client Secret** shown in this step.
5. Finish the wizard and decide who may use the app under **Configure Bindings** (no binding means everyone).

**Issuer URL:** `https://authentik.example.com/application/o/railtally/`, with your slug in place of `railtally`. The provider's page in Authentik shows it as **OpenID Configuration Issuer**. You can type it with or without the slash at the end.

::: tip Authentik 2026.11 and newer
Authentik itself now needs `AUTHENTIK_WEB__BASE_URL` set to its own address, or its server won't start. That's an Authentik setting, not a RailTally one.
:::

## Pocket ID

Pocket ID signs people in with passkeys (a fingerprint, face or security key) instead of passwords, so it pairs well with RailTally's own passwords turned off.

1. In Pocket ID, open **Administration → OIDC Clients** and add a client.
2. **Name:** `RailTally`. **Callback URLs:** paste RailTally's redirect address. Leave **Public Client** off.
3. Save. Pocket ID shows the client secret once: copy it. The client's page shows its **Client ID** (a long code). If you missed the secret, choose **Add client secret** under **Credentials → Client secrets**.
4. Optional: turn on **Skip Consent Screen**, so people aren't asked "Do you want to sign in to RailTally?" every time.

**Issuer URL:** your Pocket ID address itself, e.g. `https://id.example.com`. The client's page also shows the **OIDC Discovery URL**; pasting that into RailTally works too.

## Keycloak

Users live in a _realm_. Use one for your household or homelab, not the `master` realm Keycloak uses for its own admins.

1. In the Keycloak admin console, pick your realm, go to **Clients** and choose **Create client**.
2. **General settings:** **Client type** OpenID Connect, **Client ID** `railtally`. **Next**.
3. **Capability config:** turn **Client authentication** on and leave **Standard flow** ticked. **Next**.
4. **Login settings:** put RailTally's redirect address in **Valid redirect URIs** and RailTally's own address (e.g. `https://railtally.example.com`) in **Web origins**. **Save**.
5. Open the client's **Credentials** tab and copy the **Client secret**.

**Issuer URL:** `https://keycloak.example.com/realms/<your realm>`. For a realm called `home`, that's `https://keycloak.example.com/realms/home`.

Depending on your realm's user profile settings, Keycloak may ask people for a first name, last name and email the first time they sign in.

## When Test sign-in fails

| What you see                                                        | Likely cause                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The provider says the redirect URI is invalid                       | The redirect address at the provider doesn't match RailTally's exactly (http vs https, port, a missing `/auth/oidc/callback`). Copy it again from RailTally.                                                                                                                                                                                                                                                                       |
| "… can't be reached right now", before any provider page            | RailTally couldn't use the issuer URL. Either the server can't reach it (check that it starts with `https://`, and that the RailTally server can reach that address: Docker networks and local DNS can differ from your browser's), or the address isn't the provider's own issuer (a wrong realm or slug, for example). Use the issuer listed above for your provider, or paste its discovery address. The server log says which. |
| "The provider answered, but it calls itself by a different address" | Rare: the provider's sign-in answer named another issuer than the one saved. Use the issuer listed above for your provider.                                                                                                                                                                                                                                                                                                        |
| The provider shows an error after you sign in                       | A wrong client secret, or a client set up as public. Copy the secret again, or tick **Public client** in RailTally if the provider gave you none.                                                                                                                                                                                                                                                                                  |
