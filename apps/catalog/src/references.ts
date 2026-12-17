// The built-in lists the catalog points into (docs/community-catalog.md §4). A catalog product
// names its manufacturer, scale, road name, car type and so on by the seed `global_key`
// (`mfr:kato`, `road:bnsf`), so every RailTally install can map it onto its own lists. Uploads
// may use either the key or the name people write ("Kato", "BNSF", "Burlington Northern Santa
// Fe"); this resolves both, the way RailTally's importer does (name, then aliases, then a road's
// reporting mark). Read from seed-data/ at startup; never edited here.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { csvRecords, RETIRED_SEED_KEYS } from '@railtally/core';
import { normalizeName } from '@railtally/core/normalize';

export type RefKind =
  | 'manufacturer'
  | 'product_line'
  | 'scale'
  | 'road_name'
  | 'car_type'
  | 'prototype_model'
  | 'track_system';

const FILES: Record<RefKind, string> = {
  manufacturer: 'manufacturers.csv',
  product_line: 'product_lines.csv',
  scale: 'scales.csv',
  road_name: 'road_names.csv',
  car_type: 'lists/car_type.csv',
  prototype_model: 'lists/prototype_model.csv',
  track_system: 'lists/track_system.csv',
};

export interface RefEntry {
  key: string;
  name: string;
  /** For product lines and track systems: the manufacturer's key. */
  manufacturer: string | null;
  /** For road names: the reporting mark. */
  mark: string | null;
}

export interface References {
  /** The entry for a key or a name; null when nothing matches. `maker` narrows product lines. */
  resolve(kind: RefKind, value: string, maker?: string | null): RefEntry | null;
  get(kind: RefKind, key: string): RefEntry | null;
  counts(): Record<RefKind, number>;
  /** Every entry of a kind, by name. */
  list(kind: RefKind): RefEntry[];
}

export function loadReferences(seedDir: string): References {
  const byKey = new Map<RefKind, Map<string, RefEntry>>();
  const byName = new Map<RefKind, Map<string, RefEntry[]>>();
  for (const [kind, file] of Object.entries(FILES) as [RefKind, string][]) {
    const keys = new Map<string, RefEntry>();
    const names = new Map<string, RefEntry[]>();
    const path = join(seedDir, file);
    const rows = existsSync(path) ? csvRecords(readFileSync(path, 'utf8')) : [];
    const add = (name: string | undefined, entry: RefEntry) => {
      const norm = normalizeName(name);
      if (!norm) return;
      const list = names.get(norm) ?? [];
      if (!list.includes(entry)) list.push(entry);
      names.set(norm, list);
    };
    for (const r of rows) {
      const key = r.global_key?.trim();
      if (!key || r.hidden === 'true') continue;
      const entry: RefEntry = {
        key,
        name: r.name ?? key,
        manufacturer: r.manufacturer?.trim() || null,
        mark: r.reporting_mark?.trim() || null,
      };
      keys.set(key, entry);
      add(r.name, entry);
      for (const alias of (r.aliases ?? '').split('|')) add(alias, entry);
      if (kind === 'road_name') add(r.reporting_mark, entry);
    }
    byKey.set(kind, keys);
    byName.set(kind, names);
  }

  // A retired key (core seed/retired.ts) reads as its replacement: products stored before it was
  // retired, and installs that haven't updated, still use it.
  const byCurrentKey = (kind: RefKind, key: string) => {
    const keys = byKey.get(kind);
    return keys?.get(key) ?? keys?.get(RETIRED_SEED_KEYS[key] ?? '');
  };
  return {
    get: (kind, key) => byCurrentKey(kind, key) ?? null,
    resolve(kind, value, maker) {
      const v = value.trim();
      if (!v) return null;
      const exact = byCurrentKey(kind, v);
      if (exact) return exact;
      const found = byName.get(kind)?.get(normalizeName(v) ?? '') ?? [];
      const scoped = maker ? found.filter((e) => !e.manufacturer || e.manufacturer === maker) : found;
      return scoped.length === 1 ? (scoped[0] as RefEntry) : null;
    },
    list: (kind) => [...(byKey.get(kind)?.values() ?? [])].sort((a, b) => a.name.localeCompare(b.name)),
    counts: () => Object.fromEntries([...byKey].map(([k, m]) => [k, m.size])) as Record<RefKind, number>,
  };
}
