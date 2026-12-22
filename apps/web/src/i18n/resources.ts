// The message files bundled into the app. A new namespace: add its JSON under
// src/locales/en/ and list it here (the type check then knows its keys).

// Core's own message file (errors, history, warnings): the server sends a message key with
// each error so the screen can show it in the reader's language.
import core from '@railtally/core/locales/en/core.json';
import app from '../locales/en/app.json';
import auth from '../locales/en/auth.json';
import common from '../locales/en/common.json';
import dashboard from '../locales/en/dashboard.json';
import errors from '../locales/en/errors.json';
// `import` is a reserved word, so this namespace's variable has another name.
import importNs from '../locales/en/import.json';
import insurance from '../locales/en/insurance.json';
import items from '../locales/en/items.json';
import jmri from '../locales/en/jmri.json';
import labels from '../locales/en/labels.json';
import lists from '../locales/en/lists.json';
import orders from '../locales/en/orders.json';
import reports from '../locales/en/reports.json';
import series from '../locales/en/series.json';
import service from '../locales/en/service.json';
import settings from '../locales/en/settings.json';
import shell from '../locales/en/shell.json';
import show from '../locales/en/show.json';
import track from '../locales/en/track.json';

export const defaultNS = 'common';

export const resources = {
  en: {
    common,
    core,
    errors,
    show,
    import: importNs,
    jmri,
    insurance,
    reports,
    series,
    service,
    lists,
    track,
    orders,
    items,
    dashboard,
    settings,
    app,
    auth,
    shell,
    labels,
  },
} as const;
