// Condition is stored as 1–10 (docs/data-model.md §5 "Condition scale"). The setting
// `display.condition_scale` only changes how it's shown and picked.

export type ConditionScale = 'plain' | 'collector';

const COLLECTOR: Record<number, string> = {
  10: 'C10 Mint',
  9: 'C9 Factory new',
  8: 'C8 Like new',
  7: 'C7 Excellent',
  6: 'C6 Very good',
  5: 'C5 Good',
  4: 'C4 Fair',
  3: 'C3 Poor',
  2: 'C2 Restoration',
  1: 'C1 Junk',
};

/** Plain words, best first, each with the number it stores when picked. */
const PLAIN: { label: string; value: number; covers: number[] }[] = [
  { label: 'Mint', value: 10, covers: [10] },
  { label: 'Like new', value: 8, covers: [9, 8] },
  { label: 'Excellent', value: 7, covers: [7] },
  { label: 'Very good', value: 6, covers: [6] },
  { label: 'Good', value: 5, covers: [5] },
  { label: 'Fair', value: 4, covers: [4] },
  { label: 'Poor', value: 3, covers: [3] },
  { label: 'For parts', value: 1, covers: [2, 1] },
];

/** How a stored grade reads in the chosen scale; null for "not graded". */
export function conditionLabel(grade: number | null | undefined, scale: ConditionScale): string | null {
  if (grade == null) return null;
  if (scale === 'collector') return COLLECTOR[grade] ?? null;
  return PLAIN.find((p) => p.covers.includes(grade))?.label ?? null;
}

/** The choices a picker offers, best first. */
export function conditionOptions(scale: ConditionScale): { value: number; label: string }[] {
  if (scale === 'collector') {
    return Object.entries(COLLECTOR)
      .map(([v, label]) => ({ value: Number(v), label }))
      .sort((a, b) => b.value - a.value);
  }
  return PLAIN.map(({ label, value }) => ({ value, label }));
}

/**
 * The value a picker should show as selected for a stored grade. In plain mode a stored 9
 * shows as "Like new" (8) without changing what is stored until the user picks something.
 */
export function conditionPickerValue(grade: number | null | undefined, scale: ConditionScale): number | null {
  if (grade == null) return null;
  if (scale === 'collector') return grade;
  return PLAIN.find((p) => p.covers.includes(grade))?.value ?? null;
}
