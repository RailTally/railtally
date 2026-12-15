// Settings → Admin → Community catalog key (D4, the maintainer 2026-12-12): who this install sends to the
// community catalog as, and what the catalog says about its key. A blocked install is told how
// to write in, quoting its reference; only a key the catalog no longer knows (it was reset or
// restored) can be forgotten, so the next send gets a new one. The key itself never reaches the
// browser.

import { Alert, Button, Code, Paper, Stack, Text, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, api } from '../lib/api.ts';
import { useRefreshInstallSettings } from '../lib/queries.ts';

interface KeyData {
  displayName: string | null;
  state: 'none' | 'ok' | 'blocked' | 'unknown' | 'unreachable';
  reference: string | null;
}

const KEY = ['admin-catalog-key'];

export function CatalogKeySection() {
  const { t } = useTranslation(['settings', 'common']);
  const queryClient = useQueryClient();
  const refreshInstall = useRefreshInstallSettings();
  const q = useQuery({ queryKey: KEY, queryFn: () => api<KeyData>('/api/admin/catalog-key') });
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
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
