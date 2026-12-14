// A pasted list of series entries (roadmap 6.3 SR3; data-model §4 `series`): one per line, so
// the cars you don't own yet are on the checklist too and "missing" means something.
//
//   14 Ohio            number 14, label Ohio
//   #14 Ohio           the same ("#" is dropped)
//   14. Ohio / 14 - Ohio / 14: Ohio / 14–Ohio / 14-Ohio
//   14-A Ohio          number 14-A (a hyphen inside the number, with a name after it)
//   DC<tab>District of Columbia   a tab always ends the number, so letters work too
//   #DC District of Columbia      so does a leading "#"
//   Ohio               no number: an unnumbered entry
//
// A first word counts as a number only when it has a digit in it, follows a "#" or comes before
// a tab, so "New York" stays one label. Kept apart from the service so it has no database.

export interface PastedEntry {
  /** 1-based line in the pasted text, for messages. */
  line: number;
  number: string | null;
  label: string;
}

export interface PasteParse {
  entries: PastedEntry[];
  /** Lines that couldn't be used, and why. */
  problems: { line: number; text: string; reason: 'label_missing' | 'number_too_long' | 'label_too_long' }[];
}

const NUMBER_MAX = 20;
const LABEL_MAX = 120;
/** Separators between number and label: "14. Ohio", "14 - Ohio", "14: Ohio", "14) Ohio". */
const AFTER_NUMBER = /^[\s.:)\-–—]+/;

function split(raw: string): { number: string | null; label: string } {
  const tab = raw.indexOf('\t');
  if (tab >= 0) {
    const number = raw
      .slice(0, tab)
      .replace(/^(#\s*)+/, '')
      .trim();
    return {
      number: number || null,
      label: raw
        .slice(tab + 1)
        .replace(/\t/g, ' ')
        .trim(),
    };
  }
  const hashed = /^(#\s*)+/.exec(raw);
  const rest = hashed ? raw.slice(hashed[0].length) : raw;
  // En and em dashes always separate ("14–Ohio"). A hyphen inside the number belongs to it
  // ("14-A Ohio"), unless that would leave no name ("14-Ohio"); one at its end separates.
  let word = (/^[^\s.:)–—]+/.exec(rest)?.[0] ?? '').replace(/-+$/, '');
  if (word.includes('-') && rest.slice(word.length).replace(AFTER_NUMBER, '').trim() === '') {
    word = word.slice(0, word.indexOf('-'));
  }
  if (word && (hashed || /\d/.test(word))) {
    return { number: word, label: rest.slice(word.length).replace(AFTER_NUMBER, '').trim() };
  }
  return { number: null, label: raw.trim() };
}

export function parseSeriesPaste(text: string): PasteParse {
  const entries: PastedEntry[] = [];
  const problems: PasteParse['problems'] = [];
  text.split(/\r\n|\r|\n/).forEach((rawLine, i) => {
    const raw = rawLine.trim();
    if (raw === '') return;
    const line = i + 1;
    const { number, label } = split(raw);
    if (label === '') problems.push({ line, text: raw, reason: 'label_missing' });
    else if (number && number.length > NUMBER_MAX) problems.push({ line, text: raw, reason: 'number_too_long' });
    else if (label.length > LABEL_MAX) problems.push({ line, text: raw, reason: 'label_too_long' });
    else entries.push({ line, number, label });
  });
  return { entries, problems };
}
