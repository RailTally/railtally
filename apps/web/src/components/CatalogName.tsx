// The name asked on an install's first send to the community catalog (docs/community-catalog.md
// §6.2, §6.8): the display name, whether the catalog may credit it publicly, and the CC0
// agreement. One place for the four send dialogs. The name is public only when the person
// picks that and ticks that they understand; the default is anonymous.

import { Alert, Anchor, Checkbox, Radio, Stack, Text, TextInput } from '@mantine/core';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, api } from '../lib/api.ts';

export const NAME_PROBLEMS = [
  'empty',
  'short',
  'long',
  'link',
  'script',
  'reserved',
  'taken',
  'hidden',
  'agree',
] as const;
export type NameProblem = (typeof NAME_PROBLEMS)[number];

export interface FirstSendName {
  displayName: string;
  setDisplayName: (v: string) => void;
  /** `true`: credit the name publicly. */
  credit: boolean;
  setCredit: (v: boolean) => void;
  agreePublic: boolean;
  setAgreePublic: (v: boolean) => void;
  agreeCc0: boolean;
  setAgreeCc0: (v: boolean) => void;
  /** Why the catalog won't use the name, once it has said. */
  problem: NameProblem | null;
  setProblem: (p: NameProblem | null) => void;
  /** Everything needed is filled in. */
  ready: boolean;
  /** What a send request carries for a first send. */
  payload: { displayName: string; agreeCc0: boolean; credit: boolean; agreePublic: boolean };
  /** Notes a refusal the catalog gave for the name; true when it was one. */
  noteRefusal: (err: unknown) => boolean;
}

export function useFirstSendName(): FirstSendName {
  const [displayName, setDisplayNameState] = useState('');
  const [credit, setCredit] = useState(false);
  const [agreePublic, setAgreePublic] = useState(false);
  const [agreeCc0, setAgreeCc0] = useState(false);
  const [problem, setProblem] = useState<NameProblem | null>(null);
  return {
    displayName,
    setDisplayName: (v) => {
      setDisplayNameState(v);
      setProblem(null);
    },
    credit,
    setCredit,
    agreePublic,
    setAgreePublic,
    agreeCc0,
    setAgreeCc0,
    problem,
    setProblem,
    ready: displayName.trim() !== '' && agreeCc0 && (!credit || (agreePublic && problem === null)),
    payload: { displayName: displayName.trim(), agreeCc0, credit, agreePublic: credit && agreePublic },
    noteRefusal: (err) => {
      const code = err instanceof ApiError && err.code === 'name_refused' ? err.details.code : null;
      if (!NAME_PROBLEMS.includes(code as NameProblem)) return false;
      setProblem(code as NameProblem);
      return true;
    },
  };
}

/** The reason a name was refused, in words. */
export function NameProblemText({ problem }: { problem: NameProblem }) {
  const { t } = useTranslation('items');
  return <>{t(`catalogName.problem.${problem}`)}</>;
}

/** Whether a name could be shown publicly, asked of the catalog (through the install's server). */
export async function checkNameOnline(path: string, name: string): Promise<NameProblem | null | 'unknown'> {
  const base = /^\/api\/collections\/[^/]+/.exec(path)?.[0];
  if (!base || !name.trim()) return 'unknown';
  try {
    const answer = await api<{ available: boolean; code?: NameProblem }>(
      `${base}/catalog/name-check?${new URLSearchParams({ name })}`,
    );
    return answer.available ? null : (answer.code ?? 'taken');
  } catch {
    // Can't ask now: the catalog checks again when sending.
    return 'unknown';
  }
}

export function CatalogNameFields({ ctrl, path }: { ctrl: FirstSendName; path: string }) {
  const { t } = useTranslation('items');
  const [checked, setChecked] = useState(false);
  // The latest name asked about: an older answer arriving late is dropped.
  const asked = useRef('');
  const check = async () => {
    if (!ctrl.credit) return;
    const name = ctrl.displayName;
    asked.current = name;
    const answer = await checkNameOnline(path, name);
    if (asked.current !== name) return;
    if (answer === 'unknown') {
      // Couldn't ask: say nothing ("free" would be a guess); sending asks again.
      setChecked(false);
      return;
    }
    ctrl.setProblem(answer);
    setChecked(answer === null);
  };
  return (
    <Stack gap="xs">
      <Radio.Group
        label={t('catalogName.creditLabel')}
        value={ctrl.credit ? 'public' : 'private'}
        onChange={(v) => {
          asked.current = '';
          ctrl.setCredit(v === 'public');
          ctrl.setProblem(null);
          setChecked(false);
        }}
      >
        <Stack gap={4} mt={4}>
          <Radio value="private" label={t('catalogName.private')} />
          <Radio value="public" label={t('catalogName.public')} />
        </Stack>
      </Radio.Group>
      <TextInput
        label={t('catalogName.nameLabel')}
        description={ctrl.credit ? t('catalogName.nameHintPublic') : t('catalogName.nameHintPrivate')}
        maxLength={ctrl.credit ? 40 : 60}
        required
        value={ctrl.displayName}
        onChange={(e) => {
          asked.current = '';
          ctrl.setDisplayName(e.currentTarget.value);
          setChecked(false);
        }}
        onBlur={check}
        error={ctrl.problem ? <NameProblemText problem={ctrl.problem} /> : undefined}
        inputWrapperOrder={['label', 'input', 'description', 'error']}
      />
      {ctrl.credit && checked && !ctrl.problem && (
        <Text size="sm" c="green">
          {t('catalogName.available')}
        </Text>
      )}
      {ctrl.credit && (
        <Alert color="yellow" title={t('catalogName.publicTitle')}>
          <Stack gap="xs">
            <Text size="sm">{t('catalogName.publicWarning')}</Text>
            <Checkbox
              label={t('catalogName.agreePublic')}
              checked={ctrl.agreePublic}
              onChange={(e) => ctrl.setAgreePublic(e.currentTarget.checked)}
            />
          </Stack>
        </Alert>
      )}
      <Checkbox
        label={
          <>
            {t('catalogCard.agreeCc0')}{' '}
            <Anchor href="https://creativecommons.org/publicdomain/zero/1.0/" target="_blank" rel="noreferrer">
              {t('catalogCard.cc0')}
            </Anchor>
          </>
        }
        checked={ctrl.agreeCc0}
        onChange={(e) => ctrl.setAgreeCc0(e.currentTarget.checked)}
      />
    </Stack>
  );
}
