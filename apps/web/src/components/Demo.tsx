// Demo install pieces (railtally.app, decided 2026-11-29): the "Try the demo" card on the sign-in
// page, and the banner inside a visitor's sandbox. Both post a plain form to /demo/start, which
// answers with a redirect into a fresh sandbox (or back to the sign-in page with ?demo=busy).

import { Alert, Button, Group, Paper, Stack, Text, Title } from '@mantine/core';
import { IconPlayerPlay, IconRefresh } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { type AuthStatus, useAuthStatus } from '../lib/auth.ts';

const INSTALL_URL = 'https://railtally.com';

/** True when the signed-in person is a demo visitor. */
export function useDemoSandbox() {
  return useAuthStatus().data?.demo?.sandbox ?? null;
}

function StartForm({ children }: { children: React.ReactNode }) {
  return (
    <form method="post" action="/demo/start" style={{ display: 'contents' }}>
      {children}
    </form>
  );
}

/** Sign-in page: the way in for visitors. */
export function DemoStartCard({ status }: { status: AuthStatus | null }) {
  const { t } = useTranslation('auth');
  const problem = new URLSearchParams(window.location.search).get('demo');
  if (!status?.demo?.enabled) return null;
  return (
    <Paper withBorder p="md" radius="md">
      <Stack gap="xs">
        <Title order={4}>{t('demo.title')}</Title>
        <Text size="sm" c="dimmed">
          {t('demo.intro')}
        </Text>
        {problem === 'busy' && <Alert color="yellow">{t('demo.busy')}</Alert>}
        {problem === 'too_many' && <Alert color="yellow">{t('demo.tooMany')}</Alert>}
        <StartForm>
          <Button type="submit" leftSection={<IconPlayerPlay size={16} />} fullWidth>
            {t('demo.start')}
          </Button>
        </StartForm>
      </Stack>
    </Paper>
  );
}

/** Inside a sandbox: what this is, when it goes, and "Start over". */
export function DemoBanner() {
  const { t } = useTranslation('auth');
  const sandbox = useDemoSandbox();
  if (!sandbox) return null;
  const until = new Date(sandbox.expiresAt).toLocaleString(undefined, { timeStyle: 'short', dateStyle: 'medium' });
  return (
    <Alert color="brass" variant="light" mb="md" title={t('demo.bannerTitle')}>
      <Group justify="space-between" gap="sm" align="flex-end">
        <Text size="sm" style={{ flex: '1 1 20rem' }}>
          {t('demo.bannerBody', { hours: Math.round(sandbox.idleMinutes / 60), until })}
        </Text>
        <Group gap="xs">
          <StartForm>
            <Button type="submit" size="xs" variant="default" leftSection={<IconRefresh size={14} />}>
              {t('demo.startOver')}
            </Button>
          </StartForm>
          <Button component="a" href={INSTALL_URL} size="xs" variant="light">
            {t('demo.getIt')}
          </Button>
        </Group>
      </Group>
    </Alert>
  );
}
