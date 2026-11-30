// Text that core produces for people (errors, warnings, history lines). The words live in
// src/locales/<language>/core.json, never in code, so a translation needs no code change.
// The file uses the same format as the web app's message files (i18next: {{name}} for values,
// _one/_other for counts), so the web app loads it as its `core` namespace and can translate an
// error by its key. Browser-safe: no Node imports.
//
// Only English exists today. Errors carry their key and values (CoreError.messageKey/params) so
// the screen shows them in the reader's language; other core text is English until a language
// is added and the server passes the reader's language through.

import en from './locales/en/core.json' with { type: 'json' };

type Tree = { readonly [k: string]: string | Tree };

/** Dotted keys of the English file ("items.noBoxBarcode"), plural forms folded into their base key. */
type Keys<T, P extends string = ''> = {
  [K in keyof T & string]: T[K] extends string
    ? `${P}${K extends `${infer B}_${'one' | 'other'}` ? B : K}`
    : Keys<T[K], `${P}${K}.`>;
}[keyof T & string];
export type MessageKey = Keys<typeof en>;

export type MessageParams = Record<string, string | number | null | undefined>;

/** A piece of text by key, with the values it needs and the English it reads as. */
export interface Message {
  key: MessageKey;
  params: MessageParams;
  text: string;
}

const plural = new Intl.PluralRules('en');

function lookup(tree: Tree, path: string): string | undefined {
  let node: string | Tree | undefined = tree;
  for (const part of path.split('.')) {
    if (typeof node !== 'object' || node === null) return undefined;
    node = node[part];
  }
  return typeof node === 'string' ? node : undefined;
}

/** English text for a key: {{name}} filled in, `count` choosing between _one and _other. */
export function messageText(key: MessageKey, params: MessageParams = {}): string {
  const tree = en as Tree;
  let template: string | undefined;
  if (typeof params.count === 'number') {
    template = lookup(tree, `${key}_${plural.select(params.count)}`) ?? lookup(tree, `${key}_other`);
  }
  template ??= lookup(tree, key) ?? key;
  return template.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(params[name] ?? ''));
}

/** A message by key, e.g. `msg('items.noBoxBarcode')` or `msg('reference.notInCollection', { field, kind })`. */
export function msg(key: MessageKey, params: MessageParams = {}): Message {
  return { key, params, text: messageText(key, params) };
}

/** English text for a key built at run time (an enum value or field name); the key itself when missing. */
export function messageTextAny(key: string, params: MessageParams = {}): string {
  return messageText(key as MessageKey, params);
}

/**
 * A fixed list of labels (`history.field.<name>`…) that reads the message file each time a label
 * is used. Keys may contain dots ("equipment.weightG" reads history.field.equipment.weightG).
 */
export function messageMap<K extends string>(prefix: string, keys: readonly K[]): Record<K, string> {
  const out = {} as Record<K, string>;
  for (const key of keys) {
    Object.defineProperty(out, key, { enumerable: true, get: () => messageTextAny(`${prefix}.${key}`) });
  }
  return out;
}
