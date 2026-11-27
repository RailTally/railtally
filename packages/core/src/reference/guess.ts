// Best-guess matching for descriptive spreadsheet text (decided 2026-11-26): a Car Type cell
// like "Trinity 25,500 Gallon Tank Car" or "NSC 50' Plug Door Box Car" names its type
// somewhere inside a longer description. The import offers the guess for the user to check;
// it never replaces an exact name or alias match.
//
// How it works: the text is split into words, a misspelt word is corrected when exactly one
// list word is one letter away ("Flad" → "flat"), the word "car" is dropped (so "Box Car",
// "boxcar" and "box car" all read the same), and the longest entry name or alias found inside
// the text wins ("Covered Hopper" beats "Hopper").

export interface GuessEntry {
  id: string;
  name: string;
  aliases: readonly string[];
}

function words(s: string): string[] {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/(\d)[,.](\d)/g, '$1$2')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter((w) => w !== '');
}

/** True when b is a with one letter added, removed or changed. */
function oneEditApart(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const tail = (x: string, y: string) => x === y;
  return tail(a.slice(i + 1), b.slice(i + 1)) || tail(a.slice(i + 1), b.slice(i)) || tail(a.slice(i), b.slice(i + 1));
}

const joined = (ws: string[]) => ws.filter((w) => w !== 'car').join('');

export function guessEntry<T extends GuessEntry>(raw: string, entries: readonly T[]): T | null {
  const vocab = new Set(entries.flatMap((e) => [e.name, ...e.aliases].flatMap(words)));
  const fixed = words(raw).map((w) => {
    if (vocab.has(w) || w.length < 4 || /\d/.test(w)) return w;
    const near = [...vocab].filter((v) => v.length >= 4 && oneEditApart(w, v));
    return near.length === 1 ? (near[0] as string) : w;
  });
  const text = joined(fixed);
  let best: { entry: T; length: number } | null = null;
  for (const entry of entries) {
    for (const term of [entry.name, ...entry.aliases]) {
      const t = joined(words(term));
      if (t.length >= 3 && text.includes(t) && (!best || t.length > best.length)) best = { entry, length: t.length };
    }
  }
  return best?.entry ?? null;
}
