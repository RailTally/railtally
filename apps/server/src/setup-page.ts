// A minimal first-run setup form, served at /setup until the real web app exists
// (roadmap 1.16). Plain HTML + a little script; all dynamic text goes through
// textContent, never innerHTML. The words come from core's message file (server.setup.*):
// fixed text is escaped into the HTML, and the script's text is passed in as JSON (`L`).

import { messageTextAny } from '@railtally/core';
import en from '@railtally/core/locales/en/core.json' with { type: 'json' };
import { REGIONS } from '@railtally/shared';

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
/** Escaped English text for a setup-page key. */
const h = (key: string) => escapeHtml(messageTextAny(`server.setup.${key}`));

/**
 * The script's messages as {key: template}; it fills {{name}} itself and picks _one/_other.
 * "<" is escaped so no message can end the script tag.
 */
const SCRIPT_TEXT = JSON.stringify(en.server.setup.js).replace(/</g, '\\u003c');

/** "Regions you model" checkboxes (fixed labels from REGIONS, escaped at build time). */
const REGION_BOXES = REGIONS.map(
  (r) => `<label class="check"><input type="checkbox" name="regions" value="${r.key}"> ${escapeHtml(r.label)}</label>`,
).join('\n    ');

export const SETUP_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${h('title')}</title>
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
  .indent { margin-left: 1.75rem; }
  p.indent { margin-top: .1rem; }
</style>
</head>
<body>
<h1>${h('heading')}</h1>
<p class="muted">${h('intro')}</p>

<p id="loading">${h('loading')}</p>
<div id="done" hidden class="box"><strong id="done-title">${h('complete')}</strong> <span id="done-who"></span>
  <div><a class="button" id="open-app" href="/" hidden>${h('openApp')}</a></div></div>

<form id="form" hidden>
  <div id="identity" class="box" hidden>${h('youllBe')} <strong id="identity-name"></strong>
    <span class="muted" id="identity-via"></span></div>

  <div id="sso-first" class="box" hidden>
    <p>${h('ssoFirst')}</p>
    <a class="button" id="sso-link" href="/auth/oidc/login?returnTo=/setup">${h('signInWith')} <span id="sso-name"></span></a>
    <p class="muted" id="or-local" hidden>${h('orLocal')}</p>
  </div>

  <p id="window-open" class="muted" hidden></p>

  <div id="window-closed" class="box" hidden>
    <strong>${h('windowClosedTitle')}</strong> ${h('windowClosedBefore')} <code>docker restart railtally</code>${h('windowClosedMiddle')}
    <span id="window-minutes">30</span> ${h('windowClosedAfter')}
  </div>

  <div id="token-only" class="box" hidden>
    ${h('tokenOnlyBefore')} <strong>${h('tokenOnlyStrong')}</strong>${h('tokenOnlyAfter')} <code>docker logs railtally</code>${h('tokenOnlyEnd')}
  </div>

  <div id="token-field" hidden>
    <label>${h('tokenLabel')} <span class="muted">${h('tokenHint')}</span>
      <input name="setupToken" autocomplete="off" spellcheck="false"></label>
  </div>

  <div id="local-fields" hidden>
    <label>${h('username')} <span class="muted" id="username-hint" hidden>${h('optional')}</span> <input name="username" autocomplete="username"></label>
    <label>${h('password')} <span class="muted" id="password-hint">${h('passwordHint')}</span>
      <input name="password" type="password" autocomplete="new-password"></label>
    <div id="desktop-ask" hidden>
      <label class="check"><input type="checkbox" name="askPassword" value="1"> ${h('askPassword')}</label>
      <p class="muted">${h('askPasswordHint')}</p>
    </div>
  </div>

  <label>${h('yourName')} <span class="muted">${h('optional')}</span> <input name="displayName"></label>
  <label>${h('collectionName')} <input name="collectionName" required value="${h('collectionDefault')}"></label>
  <label>${h('currency')} <input name="baseCurrency" required value="USD" maxlength="3" pattern="[A-Za-z]{3}"></label>
  <label>${h('units')} <select name="units">
    <option value="imperial">${h('imperial')}</option>
    <option value="metric">${h('metric')}</option>
  </select></label>

  <fieldset class="box">
    <legend><strong>${h('regions')}</strong></legend>
    <p class="muted">${h('regionsHint')}</p>
    <div class="regions">
    ${REGION_BOXES}
    </div>
  </fieldset>

  <fieldset class="box" id="online">
    <legend><strong>${h('online')}</strong></legend>
    <p class="muted">${h('onlineHint')}</p>
    <label class="check"><input type="checkbox" name="wikidataLookup" value="1"> ${h('wikidataLookup')}</label>
    <p class="muted indent">${h('wikidataLookupHint')}</p>
    <label class="check"><input type="checkbox" name="catalogLookup" value="1"> ${h('catalogLookup')}</label>
    <p class="muted indent">${h('catalogLookupHint')}</p>
    <label class="check indent"><input type="checkbox" name="catalogSubmit" value="1" disabled> ${h('catalogSubmit')}</label>
    <p class="muted indent">${h('catalogSubmitHint')}</p>
    <label class="check"><input type="checkbox" name="updateCheck" value="1"> ${h('updateCheck')}</label>
    <p class="muted indent">${h('updateCheckHint')}</p>
  </fieldset>

  <p id="error" class="error" hidden></p>
  <button type="submit" id="submit">${h('submit')}</button>
</form>

<script>
(async () => {
  const L = ${SCRIPT_TEXT};
  const plural = new Intl.PluralRules('en');
  const say = (key, params) => {
    params = params || {};
    let tpl = typeof params.count === 'number' ? (L[key + '_' + plural.select(params.count)] || L[key + '_other']) : undefined;
    tpl = tpl || L[key] || key;
    return tpl.replace(/\\{\\{(\\w+)\\}\\}/g, (_, n) => String(params[n] ?? ''));
  };
  const $ = (id) => document.getElementById(id);
  const form = $('form');
  let method = null;
  const res = await fetch('/api/auth/status');
  const status = await res.json();
  $('loading').hidden = true;
  if (!res.ok) {
    // Still starting, or failed to start for good: /healthz says which (pre-beta review).
    const health = await fetch('/healthz').then((r) => r.json()).catch(() => null);
    $('done').hidden = false;
    // Setup isn't complete while the server is starting or failed to (Antigravity review R4).
    $('done-title').hidden = true;
    $('done-who').textContent = say(health && health.status === 'failed' ? 'startFailed' : 'starting');
    return;
  }
  if (!status.setupRequired) {
    $('done').hidden = false;
    $('done-who').textContent = status.user ? say('signedInAs', { name: status.user.displayName }) : say('signInToContinue');
    $('open-app').hidden = false;
    return;
  }
  form.hidden = false;
  const windowOpen = Boolean(status.setup && status.setup.windowOpen);
  const desktop = Boolean(status.setup && status.setup.always);
  if (desktop) {
    // Desktop app: no window, no token to mention; opens without signing in unless asked to.
    $('desktop-ask').hidden = false;
    const hint = () => {
      $('password-hint').textContent = form.elements.askPassword.checked ? say('passwordHintRequired') : say('passwordHintOptional');
      // With no password the username isn't used yet (it's asked for when one is added): a
      // password typed needs one too (Antigravity review R5).
      $('username-hint').hidden = form.elements.askPassword.checked || form.elements.password.value !== '';
    };
    form.elements.askPassword.addEventListener('change', hint);
    form.elements.password.addEventListener('input', hint);
    hint();
  } else if (windowOpen) {
    const minutes = Math.max(1, Math.round((status.setup.windowEndsAt - Date.now()) / 60000));
    $('window-open').textContent = say('openFor', { count: minutes });
    $('window-open').hidden = false;
  } else {
    const minutes = status.setup ? status.setup.windowMinutes : 0;
    if (minutes > 0) {
      $('window-minutes').textContent = String(minutes);
      $('window-closed').hidden = false;
    } else {
      $('token-only').hidden = false;
      // The only way in: the browser asks for it before sending.
      form.elements.setupToken.required = true;
    }
    $('token-field').hidden = false;
  }
  const pending = status.pendingIdentity;
  if (pending) {
    method = pending.provider;
    $('identity').hidden = false;
    $('identity-name').textContent = pending.displayName || pending.email || say('thisAccount');
    $('identity-via').textContent = pending.provider === 'oidc' ? say('viaSso') : say('viaProxy');
  } else {
    // status.oidc lists the single sign-on providers (empty when none is set up); setup offers the first.
    const sso = (status.oidc || [])[0];
    if (sso) {
      $('sso-first').hidden = false;
      $('sso-name').textContent = sso.name;
      $('sso-link').href = sso.loginUrl + (sso.loginUrl.includes('?') ? '&' : '?') + 'returnTo=/setup';
    }
    if (status.modes.includes('local')) {
      method = 'local';
      $('local-fields').hidden = false;
      if (sso) $('or-local').hidden = false;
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
    if (/^Europe\\/(London|Belfast|Isle_of_Man|Jersey|Guernsey)/.test(tz)) return 'GBP';
    if (/^Europe\\/(Zurich|Busingen|Vaduz)/.test(tz)) return 'CHF';
    if (tz === 'Europe/Stockholm') return 'SEK';
    if (tz === 'Europe/Oslo') return 'NOK';
    if (tz === 'Europe/Copenhagen') return 'DKK';
    if (tz === 'Europe/Warsaw') return 'PLN';
    if (tz === 'Europe/Prague') return 'CZK';
    if (tz === 'Europe/Budapest') return 'HUF';
    if (/^Europe\\/(Dublin|Paris|Brussels|Amsterdam|Luxembourg|Monaco|Berlin|Vienna|Bratislava|Ljubljana|Helsinki|Rome|Madrid|Lisbon|Athens|Malta|San_Marino|Vatican|Andorra|Tallinn|Riga|Vilnius|Zagreb)/.test(tz) || /^Atlantic\\/(Canary|Madeira|Azores)/.test(tz)) return 'EUR';
    if (/^America\\/(Toronto|Vancouver|Edmonton|Winnipeg|Halifax|St_Johns|Regina|Montreal|Moncton|Whitehorse|Yellowknife|Iqaluit)/.test(tz) || tz.startsWith('Canada/')) return 'CAD';
    if (tz === 'Asia/Tokyo') return 'JPY';
    if (tz.startsWith('Australia/')) return 'AUD';
    if (tz === 'Pacific/Auckland' || tz === 'Pacific/Chatham') return 'NZD';
    return 'USD';
  })();
  form.elements.baseCurrency.value = currencyGuess;
  const langRegion = ((navigator.language || '').split(/[-_]/)[1] || '').toUpperCase();
  form.elements.units.value = ['US', 'LR', 'MM'].includes(langRegion) ? 'imperial' : 'metric';

  // The demo keeps its own online settings: the server ignores these (Antigravity review R6).
  if (status.demo && status.demo.enabled) $('online').hidden = true;

  // Sending needs lookups on (as in Settings → Admin): greyed out and unticked until then.
  const catalogBoxes = () => {
    const on = form.elements.catalogLookup.checked;
    form.elements.catalogSubmit.disabled = !on;
    if (!on) form.elements.catalogSubmit.checked = false;
  };
  form.elements.catalogLookup.addEventListener('change', catalogBoxes);
  catalogBoxes();

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    const regions = Array.from(form.querySelectorAll('input[name="regions"]:checked')).map((i) => i.value);
    if (!regions.length) {
      $('error').textContent = say('pickRegion');
      $('error').hidden = false;
      return;
    }
    const catalogLookup = form.elements.catalogLookup.checked;
    const body = { method, collectionName: data.collectionName, baseCurrency: data.baseCurrency.toUpperCase(), units: data.units, regions,
      catalogLookup, catalogSubmit: catalogLookup && form.elements.catalogSubmit.checked,
      wikidataLookup: form.elements.wikidataLookup.checked, updateCheck: form.elements.updateCheck.checked };
    if (data.setupToken && data.setupToken.trim()) body.setupToken = data.setupToken.trim();
    if (data.displayName) body.displayName = data.displayName;
    if (method === 'local') { body.username = data.username; body.password = data.password; }
    if (desktop) body.askPassword = Boolean(data.askPassword);
    $('error').hidden = true;
    const r = await fetch('/api/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const out = await r.json().catch(() => ({}));
    if (r.ok) {
      form.hidden = true; $('done').hidden = false;
      $('done-who').textContent = say('ready', { name: out.user.displayName, collection: out.collection.name });
      $('open-app').hidden = false;
      return;
    }
    const known = ['invalid_setup_token', 'setup_window_closed', 'setup_token_required', 'weak_password', 'invalid_username', 'no_oidc_identity', 'setup_already_done', 'too_many_attempts'];
    $('error').textContent = known.includes(out.error) ? say(out.error) : say('failed', { reason: out.error || r.status });
    $('error').hidden = false;
  });
})();
</script>
</body>
</html>`;
