// Settings → Admin → Community catalog key (D4, the maintainer 2026-12-12): who this install sends to the
// community catalog as, and what the catalog says about its key. A blocked install is told how
// to write in, quoting its reference; only a key the catalog no longer knows (it was reset or
// restored) can be forgotten, so the next send gets a new one. The key itself never reaches the
// browser.

import { Alert, Button, Checkbox, Code, Group, Paper, Stack, Switch, Text, TextInput, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, api } from '../lib/api.ts';
import { useRefreshInstallSettings } from '../lib/queries.ts';
import { NAME_PROBLEMS, type NameProblem } from './CatalogName.tsx';

interface KeyData {
  displayName: string | null;
  state: 'none' | 'ok' | 'blocked' | 'unknown' | 'unreachable';
  reference: string | null;
  /** Shown by name on the catalog's public pages (a catalog from before credit sends none of the three). */
  credit?: boolean;
  /** The install has answered whether to be credited. */
  decided?: boolean;
  hidden?: boolean;
}

const KEY = ['admin-catalog-key'];

export function CatalogKeySection() {
  const { t } = useTranslation(['settings', 'common', 'items']);
  const queryClient = useQueryClient();
  const refreshInstall = useRefreshInstallSettings();
  const q = useQuery({ queryKey: KEY, queryFn: () => api<KeyData>('/api/admin/catalog-key') });
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [editing, setEditing] = useState(false);
  const [newName, setNewName] = useState('');
  const [wantsCredit, setWantsCredit] = useState(false);
  const [agreePublic, setAgreePublic] = useState(false);
  const [problem, setProblem] = useState<NameProblem | null>(null);
  // Nothing to show until this install has sent something.
  if (!q.data || q.data.state === 'none') return null;
  const data = q.data;

  const forget = async () => {
    setBusy(true);
    try {
      const done = await api<{ forgotten: boolean; waitingReset: number }>('/api/admin/catalog-key/forget', {
        method: 'POST',
      });
      notifications.show({ color: 'green', message: t('catalogKey.forgotten', { count: done.waitingReset }) });
      await queryClient.invalidateQueries({ queryKey: KEY });
      // Nothing has been sent under a key now: Settings' CC0 note changes (R3).
      await refreshInstall();
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('common:unreachable') });
      await queryClient.invalidateQueries({ queryKey: KEY });
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };

  /** Saves how the install is credited; the catalog may refuse the name. */
  const saveCredit = async (change: { displayName?: string; credit?: boolean; agreePublic?: boolean }) => {
    setBusy(true);
    setProblem(null);
    try {
      await api('/api/admin/catalog-key/credit', { method: 'POST', body: change });
      notifications.show({ color: 'green', message: t('catalogKey.creditSaved') });
      setEditing(false);
      setAgreePublic(false);
      await queryClient.invalidateQueries({ queryKey: KEY });
    } catch (err) {
      const code = err instanceof ApiError && err.code === 'name_refused' ? err.details.code : null;
      if (NAME_PROBLEMS.includes(code as NameProblem)) setProblem(code as NameProblem);
      else
        notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('common:unreachable') });
    } finally {
      setBusy(false);
    }
  };
  const credited = data.credit === true;
  // A catalog from before credit answers nothing about it: nothing to ask or change.
  const knowsCredit = data.credit !== undefined;
  const mayChange = data.state === 'ok' && knowsCredit && data.hidden !== true;

  return (
    <Paper withBorder p="md" radius="md">
      <Stack gap="sm">
        <div>
          <Title order={4}>{t('catalogKey.title')}</Title>
          <Text size="sm" c="dimmed">
            {t('catalogKey.hint', { name: data.displayName ?? '' })}
          </Text>
        </div>
        {data.state === 'ok' && (
          <Text size="sm">
            {t('catalogKey.ok')} <Code>{data.reference ?? '—'}</Code>
          </Text>
        )}
        {data.state === 'ok' && knowsCredit && (
          <Text size="sm">
            {data.hidden
              ? t('catalogKey.creditHidden')
              : credited
                ? t('catalogKey.creditPublic', { name: data.displayName ?? '' })
                : t('catalogKey.creditPrivate')}
          </Text>
        )}
        {mayChange && data.decided === false && !editing && (
          <Alert color="yellow" title={t('catalogKey.promptTitle')}>
            <Stack gap="xs">
              <Text size="sm">{t('catalogKey.promptBody', { name: data.displayName ?? '' })}</Text>
              <Checkbox
                label={t('catalogKey.agreePublic')}
                checked={agreePublic}
                onChange={(e) => setAgreePublic(e.currentTarget.checked)}
              />
              {problem && (
                <Text size="sm" c="red">
                  {t(`items:catalogName.problem.${problem}`)}
                </Text>
              )}
              <Group gap="xs">
                <Button
                  size="xs"
                  disabled={!agreePublic}
                  loading={busy}
                  onClick={() => saveCredit({ credit: true, agreePublic: true })}
                >
                  {t('catalogKey.creditMe')}
                </Button>
                <Button size="xs" variant="default" loading={busy} onClick={() => saveCredit({ credit: false })}>
                  {t('catalogKey.stayAnonymous')}
                </Button>
                <Button
                  size="xs"
                  variant="subtle"
                  onClick={() => {
                    setEditing(true);
                    setNewName(data.displayName ?? '');
                    setWantsCredit(true);
                  }}
                >
                  {t('catalogKey.pickAnother')}
                </Button>
              </Group>
            </Stack>
          </Alert>
        )}
        {mayChange && (data.decided !== false || editing) && !editing && (
          <div>
            <Button
              size="xs"
              variant="default"
              onClick={() => {
                setEditing(true);
                setNewName(data.displayName ?? '');
                setWantsCredit(credited);
              }}
            >
              {t('catalogKey.change')}
            </Button>
          </div>
        )}
        {mayChange && editing && (
          <Stack gap="xs">
            <TextInput
              label={t('catalogKey.nameLabel')}
              maxLength={wantsCredit ? 40 : 60}
              value={newName}
              onChange={(e) => {
                setNewName(e.currentTarget.value);
                setProblem(null);
              }}
              error={problem ? t(`items:catalogName.problem.${problem}`) : undefined}
            />
            <Switch
              label={t('catalogKey.creditSwitch')}
              checked={wantsCredit}
              onChange={(e) => setWantsCredit(e.currentTarget.checked)}
            />
            {wantsCredit && (
              <Checkbox
                label={t('catalogKey.agreePublic')}
                checked={agreePublic || credited}
                disabled={credited}
                onChange={(e) => setAgreePublic(e.currentTarget.checked)}
              />
            )}
            <Group gap="xs">
              <Button
                size="xs"
                loading={busy}
                disabled={!newName.trim() || (wantsCredit && !credited && !agreePublic)}
                onClick={() =>
                  saveCredit({ displayName: newName.trim(), credit: wantsCredit, agreePublic: wantsCredit })
                }
              >
                {t('catalogKey.save')}
              </Button>
              <Button
                size="xs"
                variant="default"
                onClick={() => {
                  setEditing(false);
                  setProblem(null);
                }}
              >
                {t('catalogKey.cancel')}
              </Button>
            </Group>
          </Stack>
        )}
        {data.state === 'blocked' && (
          <Alert color="red" title={t('catalogKey.blockedTitle')}>
            <Text size="sm">{t('catalogKey.blocked', { reference: data.reference ?? '—' })}</Text>
          </Alert>
        )}
        {data.state === 'unreachable' && <Text size="sm">{t('catalogKey.unreachable')}</Text>}
        {data.state === 'unknown' && (
          <Alert color="yellow" title={t('catalogKey.unknownTitle')}>
            <Stack gap="xs">
              <Text size="sm">{t('catalogKey.unknown')}</Text>
              {confirming ? (
                <Stack gap="xs">
                  <Text size="sm">{t('catalogKey.confirm')}</Text>
                  <div>
                    <Button color="red" size="xs" loading={busy} onClick={forget} mr="xs">
                      {t('catalogKey.forget')}
                    </Button>
                    <Button variant="default" size="xs" onClick={() => setConfirming(false)}>
                      {t('catalogKey.cancel')}
                    </Button>
                  </div>
                </Stack>
              ) : (
                <div>
                  <Button variant="default" size="xs" onClick={() => setConfirming(true)}>
                    {t('catalogKey.forget')}
                  </Button>
                </div>
              )}
            </Stack>
          </Alert>
        )}
      </Stack>
    </Paper>
  );
}
