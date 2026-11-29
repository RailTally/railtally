// A minimal first-run setup form, served at /setup until the real web app exists
// (roadmap 1.16). Plain HTML + a little script; all dynamic text goes through
// textContent, never innerHTML.

import { REGIONS } from '@railtally/shared';

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

/** "Regions you model" checkboxes (fixed labels from REGIONS, escaped at build time). */
const REGION_BOXES = REGIONS.map(
  (r) => `<label class="check"><input type="checkbox" name="regions" value="${r.key}"> ${escapeHtml(r.label)}</label>`,
).join('\n    ');

export const SETUP_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>RailTally setup</title>
<style>
  :root { color-scheme: light dark; --accent: #2f6f4f; }
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 34rem; margin: 2rem auto; padding: 0 1rem; }
  h1 { font-size: 1.5rem; margin-bottom: .25rem; }
  label { display: block; margin-top: 1rem; font-weight: 600; }
  input, select { width: 100%; box-sizing: border-box; padding: .5rem; font: inherit; margin-top: .25rem; }
  button, .button { margin-top: 1.5rem; padding: .6rem 1.2rem; font: inherit; background: var(--accent); color: #fff;
    border: 0; border-radius: .3rem; cursor: pointer; text-decoration: none; display: inline-block; }
  .muted { opacity: .75; font-size: .9rem; }
  .box { border: 1px solid #8884; border-radius: .4rem; padding: 1rem; margin-top: 1rem; }
  .error { color: #c0392b; font-weight: 600; }
  [hidden] { display: none !important; }
  .regions { display: grid; grid-template-columns: repeat(auto-fill, minmax(14rem, 1fr)); gap: 0 1rem; }
  label.check { font-weight: 400; margin-top: .35rem; display: flex; gap: .5rem; align-items: center; }
  label.check input { width: auto; margin: 0; }
</style>
</head>
<body>
<h1>Set up RailTally</h1>
<p class="muted">Create the administrator account and your first collection. You only do this once: after setup, this page closes.</p>

<p id="loading">Loading…</p>
<div id="done" hidden class="box"><strong>Setup is complete.</strong> <span id="done-who"></span></div>

<form id="form" hidden>
  <div id="identity" class="box" hidden>You'll be the administrator as <strong id="identity-name"></strong>
    <span class="muted" id="identity-via"></span></div>

  <div id="sso-first" class="box" hidden>
    <p>To use single sign-on, sign in first; you'll come back here.</p>
    <a class="button" id="sso-link" href="/auth/oidc/login?returnTo=/setup">Sign in with <span id="sso-name"></span></a>
    <p class="muted" id="or-local" hidden>…or create a local password account below.</p>
  </div>

  <p id="window-open" class="muted" hidden></p>

  <div id="window-closed" class="box" hidden>
    <strong>The setup window has closed.</strong> For safety, setup only stays open for a while after
    RailTally starts. Restart RailTally (for Docker: <code>docker restart railtally</code>) and reload this
    page within <span id="window-minutes">30</span> minutes. If you can read the server log, you can instead
    paste the setup token from it below.
  </div>

  <div id="token-only" class="box" hidden>
    This server is set to need a <strong>setup token</strong>. It is printed in the server log
    (for Docker: <code>docker logs railtally</code>).
  </div>

  <div id="token-field" hidden>
    <label>Setup token <span class="muted">(printed in the server log)</span>
      <input name="setupToken" autocomplete="off" spellcheck="false"></label>
  </div>

  <div id="local-fields" hidden>
    <label>Username <input name="username" autocomplete="username"></label>
    <label>Password <span class="muted">(at least 10 characters)</span>
      <input name="password" type="password" autocomplete="new-password"></label>
  </div>

  <label>Your name <span class="muted">(optional)</span> <input name="displayName"></label>
  <label>Collection name <input name="collectionName" required value="My Collection"></label>
  <label>Currency <input name="baseCurrency" required value="USD" maxlength="3" pattern="[A-Za-z]{3}"></label>
  <label>Units <select name="units">
    <option value="imperial">Imperial (ounces, inches, scale feet)</option>
    <option value="metric">Metric (grams, millimetres, scale metres)</option>
  </select></label>

  <fieldset class="box">
    <legend><strong>Regions you model</strong></legend>
    <p class="muted">RailTally loads built-in railways and locomotive models for these regions. You can add more later in Settings.</p>
    <div class="regions">
    ${REGION_BOXES}
    </div>
  </fieldset>

  <p id="error" class="error" hidden></p>
  <button type="submit" id="submit">Create administrator</button>
</form>

<script>
(async () => {
  const $ = (id) => document.getElementById(id);
  const form = $('form');
  let method = null;
  const res = await fetch('/api/auth/status');
  const status = await res.json();
  $('loading').hidden = true;
  if (!res.ok) { $('done').hidden = false; $('done-who').textContent = 'The server is still starting; reload in a moment.'; return; }
  if (!status.setupRequired) {
    $('done').hidden = false;
    $('done-who').textContent = status.user ? 'You are signed in as ' + status.user.displayName + '.' : 'Sign in to continue.';
    return;
  }
  form.hidden = false;
  const windowOpen = Boolean(status.setup && status.setup.windowOpen);
  if (windowOpen) {
    const minutes = Math.max(1, Math.round((status.setup.windowEndsAt - Date.now()) / 60000));
    $('window-open').textContent = 'Setup is open for about ' + minutes + ' more minute' + (minutes === 1 ? '' : 's') + '.';
    $('window-open').hidden = false;
  } else {
    const minutes = status.setup ? status.setup.windowMinutes : 0;
    if (minutes > 0) {
      $('window-minutes').textContent = String(minutes);
      $('window-closed').hidden = false;
    } else {
      $('token-only').hidden = false;
    }
    $('token-field').hidden = false;
  }
  const pending = status.pendingIdentity;
  if (pending) {
    method = pending.provider;
    $('identity').hidden = false;
    $('identity-name').textContent = pending.displayName || pending.email || 'this account';
    $('identity-via').textContent = pending.provider === 'oidc' ? '(single sign-on)' : '(your proxy login)';
  } else {
    if (status.oidc) {
      $('sso-first').hidden = false;
      $('sso-name').textContent = status.oidc.name;
    }
    if (status.modes.includes('local')) {
      method = 'local';
      $('local-fields').hidden = false;
      if (status.oidc) $('or-local').hidden = false;
    }
  }
  if (!method) { $('submit').hidden = true; return; }

  // Pre-tick the region the browser's time zone suggests (a guess; easy to change).
  const tz = (Intl.DateTimeFormat().resolvedOptions().timeZone || '');
  const guess = (() => {
    if (/^America\\/(Argentina|Sao_Paulo|Santiago|Lima|Bogota|Caracas|Montevideo|La_Paz|Asuncion|Guayaquil|Havana|Panama|Costa_Rica|Guatemala)/.test(tz)) return 'latin_america';
    if (tz.startsWith('America/') || tz.startsWith('US/') || tz.startsWith('Canada/')) return 'north_america';
    if (/^Europe\\/(London|Dublin|Belfast|Isle_of_Man|Jersey|Guernsey)/.test(tz)) return 'uk_ireland';
    if (/^Europe\\/(Paris|Brussels|Amsterdam|Luxembourg|Monaco)/.test(tz)) return 'western_europe';
    if (/^Europe\\/(Berlin|Vienna|Zurich|Prague|Warsaw|Budapest|Bratislava|Ljubljana|Vaduz|Busingen)/.test(tz)) return 'central_europe';
    if (/^Europe\\/(Stockholm|Oslo|Copenhagen|Helsinki)|^Atlantic\\/Reykjavik/.test(tz)) return 'northern_europe';
    if (/^Europe\\/(Rome|Madrid|Lisbon|Athens|Malta|San_Marino|Vatican|Andorra)|^Atlantic\\/(Canary|Madeira|Azores)/.test(tz)) return 'southern_europe';
    if (tz.startsWith('Europe/')) return 'eastern_europe';
    if (tz === 'Asia/Tokyo') return 'japan';
    if (tz.startsWith('Australia/') || tz === 'Pacific/Auckland' || tz === 'Pacific/Chatham') return 'australia_nz';
    if (tz.startsWith('Africa/')) return 'africa';
    if (tz.startsWith('Asia/')) return 'asia';
    return 'north_america';
  })();
  const guessed = form.querySelector('input[name="regions"][value="' + guess + '"]');
  if (guessed) guessed.checked = true;

  // Currency and units guesses too (easy to change): from the time zone and the browser language.
  const currencyGuess = (() => {
    if (/^Europe/(London|Belfast|Isle_of_Man|Jersey|Guernsey)/.test(tz)) return 'GBP';
    if (/^Europe/(Zurich|Busingen|Vaduz)/.test(tz)) return 'CHF';
    if (tz === 'Europe/Stockholm') return 'SEK';
    if (tz === 'Europe/Oslo') return 'NOK';
    if (tz === 'Europe/Copenhagen') return 'DKK';
    if (tz === 'Europe/Warsaw') return 'PLN';
    if (tz === 'Europe/Prague') return 'CZK';
    if (tz === 'Europe/Budapest') return 'HUF';
    if (/^Europe/(Dublin|Paris|Brussels|Amsterdam|Luxembourg|Monaco|Berlin|Vienna|Bratislava|Ljubljana|Helsinki|Rome|Madrid|Lisbon|Athens|Malta|San_Marino|Vatican|Andorra|Tallinn|Riga|Vilnius|Zagreb)/.test(tz) || /^Atlantic/(Canary|Madeira|Azores)/.test(tz)) return 'EUR';
    if (/^America/(Toronto|Vancouver|Edmonton|Winnipeg|Halifax|St_Johns|Regina|Montreal|Moncton|Whitehorse|Yellowknife|Iqaluit)/.test(tz) || tz.startsWith('Canada/')) return 'CAD';
    if (tz === 'Asia/Tokyo') return 'JPY';
    if (tz.startsWith('Australia/')) return 'AUD';
    if (tz === 'Pacific/Auckland' || tz === 'Pacific/Chatham') return 'NZD';
    return 'USD';
  })();
  form.elements.baseCurrency.value = currencyGuess;
  const langRegion = ((navigator.language || '').split(/[-_]/)[1] || '').toUpperCase();
  form.elements.units.value = ['US', 'LR', 'MM'].includes(langRegion) ? 'imperial' : 'metric';

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    const regions = Array.from(form.querySelectorAll('input[name="regions"]:checked')).map((i) => i.value);
    if (!regions.length) {
      $('error').textContent = 'Pick at least one region you model.';
      $('error').hidden = false;
      return;
    }
    const body = { method, collectionName: data.collectionName, baseCurrency: data.baseCurrency.toUpperCase(), units: data.units, regions };
    if (data.setupToken && data.setupToken.trim()) body.setupToken = data.setupToken.trim();
    if (data.displayName) body.displayName = data.displayName;
    if (method === 'local') { body.username = data.username; body.password = data.password; }
    $('error').hidden = true;
    const r = await fetch('/api/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const out = await r.json().catch(() => ({}));
    if (r.ok) {
      form.hidden = true; $('done').hidden = false;
      $('done-who').textContent = 'Signed in as ' + out.user.displayName + '. Collection "' + out.collection.name + '" is ready.';
      return;
    }
    const messages = {
      invalid_setup_token: 'That setup token is wrong. Copy it again from the server log (it changes on every restart).',
      setup_window_closed: 'The setup window has closed. Restart RailTally, then reload this page.',
      weak_password: 'The password needs at least 10 characters.',
      invalid_username: 'Usernames: letters, numbers, dots, dashes, @ and underscores.',
      no_oidc_identity: 'Your sign-in expired. Sign in again.',
      setup_already_done: 'Setup was already completed.',
      too_many_attempts: 'Too many wrong tokens. Wait 15 minutes.',
    };
    $('error').textContent = messages[out.error] || ('Setup failed: ' + (out.error || r.status));
    $('error').hidden = false;
  });
})();
</script>
</body>
</html>`;
