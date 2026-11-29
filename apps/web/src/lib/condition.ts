// Condition grades in the current language. Which grades exist and how plain words cover them
// stays in packages/shared (the server's insurance export uses it too); the words come from
// src/locales/<language>/labels.json (`condition.plain.<value>`, `condition.collector.<value>`).

import {
  type ConditionScale,
  conditionPickerValue,
  conditionLabel as englishLabel,
  conditionOptions as englishOptions,
} from '@railtally/shared';
import { tKey } from '../i18n/index.ts';

const word = (scale: ConditionScale, value: number, english: string) =>
  tKey(`labels:condition.${scale}.${value}`, { defaultValue: english });

/** How a stored grade reads in the chosen scale; null for "not graded". */
export function conditionLabel(grade: number | null | undefined, scale: ConditionScale): string | null {
  const english = englishLabel(grade, scale);
  const value = conditionPickerValue(grade, scale);
  return english == null || value == null ? null : word(scale, value, english);
}

/** The choices a picker offers, best first. */
export function conditionOptions(scale: ConditionScale): { value: number; label: string }[] {
  return englishOptions(scale).map((o) => ({ value: o.value, label: word(scale, o.value, o.label) }));
}
