// Demo install pieces (railtally.app, decided 2026-11-29): the "Try the demo" card on the sign-in
// page, and the banner inside a visitor's sandbox. Both post a plain form to /demo/start, which
// answers with a redirect into a fresh sandbox (or back to the sign-in page with ?demo=busy).

import { Alert, Button, Group, Loader, Paper, Stack, Text, Title } from '@mantine/core';
import { IconPlayerPlay, IconRefresh } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { type AuthStatus, useAuthStatus } from '../lib/auth.ts';

const INSTALL_URL = 'https://railtally.com';

/** True when the signed-in person is a demo visitor. */
export function useDemoSandbox() {
  return useAuthStatus().data?.demo?.sandbox ?? null;
}

/**
 * The plain form post to /demo/start. Its button shows it's working once clicked: usually a
 * ready sandbox opens at once, but with the server's pool empty one is made on the spot, which
 * takes a few seconds. Coming back with the browser's Back button resets it.
 */
function StartForm({ children }: { children: (busy: boolean) => React.ReactNode }) {
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const reset = (e: PageTransitionEvent) => e.persisted && setBusy(false);
    window.addEventListener('pageshow', reset);
    return () => window.removeEventListener('pageshow', reset);
  }, []);
  return (
    <form
      method="post"
      action="/demo/start"
      style={{ display: 'contents' }}
      onSubmit={(e) => {
        if (busy) e.preventDefault(); // one sandbox per click
        setBusy(true);
      }}
    >
      {children(busy)}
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
          {(busy) => (
            <Button
              type="submit"
              leftSection={busy ? <Loader size={16} color="white" /> : <IconPlayerPlay size={16} />}
              fullWidth
              aria-busy={busy}
            >
              {busy ? t('demo.starting') : t('demo.start')}
            </Button>
          )}
        </StartForm>
        <Text size="xs" c="dimmed">
          {t('demo.counted')}
        </Text>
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
            {(busy) => (
              <Button
                type="submit"
                size="xs"
                variant="default"
                leftSection={busy ? <Loader size={14} /> : <IconRefresh size={14} />}
                aria-busy={busy}
              >
                {busy ? t('demo.starting') : t('demo.startOver')}
              </Button>
            )}
          </StartForm>
          <Button component="a" href={INSTALL_URL} size="xs" variant="light">
            {t('demo.getIt')}
          </Button>
        </Group>
      </Group>
    </Alert>
  );
}
