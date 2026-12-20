// Settings → Account: two-step sign-in (authenticator app) and your signed-in browsers.
// Settings → Admin: the Security check. Browser logins only.

import {
  Alert,
  Badge,
  Button,
  Code,
  Group,
  Modal,
  Paper,
  PasswordInput,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, api } from '../lib/api.ts';
import { QrCode } from './NetworkSection.tsx';

interface TwoStepState {
  enabled: boolean;
  recoveryLeft: number;
  canUse: boolean;
}
interface Started {
  secret: string;
  otpauthUrl: string;
}

export function TwoStepSection() {
  const { t } = useTranslation(['auth', 'common']);
  const queryClient = useQueryClient();
  const q = useQuery({ queryKey: ['me-two-step'], queryFn: () => api<TwoStepState>('/api/me/two-step') });
  const [asking, setAsking] = useState<'start' | 'disable' | null>(null);
  const [started, setStarted] = useState<Started | null>(null);
  const [recovery, setRecovery] = useState<string[] | null>(null);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['me-two-step'] });
    queryClient.invalidateQueries({ queryKey: ['me-sessions'] });
  };
  const close = () => {
    setAsking(null);
    setPassword('');
    setError(null);
  };
  const fail = (err: unknown) => setError(err instanceof ApiError ? err.message : t('common:unreachable'));

  const start = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setStarted(await api<Started>('/api/me/two-step/start', { method: 'POST', body: { password } }));
      close();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };
  const confirm = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ recoveryCodes: string[] }>('/api/me/two-step/confirm', { method: 'POST', body: { code } });
      setStarted(null);
      setCode('');
      setRecovery(r.recoveryCodes);
      refresh();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };
  const disable = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('/api/me/two-step/disable', { method: 'POST', body: { password } });
      notifications.show({ message: t('twoStep.turnedOff') });
      close();
      refresh();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  // Nothing to set up for someone who signs in only through single sign-on or a proxy.
  if (!q.data?.canUse) return null;
  const { enabled, recoveryLeft } = q.data;
  return (
    <Paper withBorder p="md" radius="md">
      <Stack gap="sm">
        <div>
          <Group gap="xs">
            <Title order={4}>{t('twoStep.title')}</Title>
            <Badge color={enabled ? 'green' : 'gray'} variant="light">
              {enabled ? t('twoStep.on') : t('twoStep.off')}
            </Badge>
          </Group>
          <Text size="sm" c="dimmed">
            {t('twoStep.hint')}
          </Text>
        </div>
        {enabled && <Text size="sm">{t('twoStep.recoveryLeft', { count: recoveryLeft })}</Text>}
        {started ? (
          <form onSubmit={confirm}>
            <Stack gap="sm" maw={360}>
              <Text size="sm">{t('twoStep.scan')}</Text>
              <QrCode text={started.otpauthUrl} label={t('twoStep.qrLabel')} />
              <Text size="sm">{t('twoStep.orType')}</Text>
              <Code block style={{ wordBreak: 'break-all' }}>
                {started.secret}
              </Code>
              <TextInput
                label={t('twoStep.firstCode')}
                value={code}
                onChange={(e) => setCode(e.currentTarget.value)}
                inputMode="numeric"
                autoComplete="one-time-code"
                required
              />
              {error && (
                <Alert color="red" variant="light">
                  {error}
                </Alert>
              )}
              <Group gap="xs">
                <Button type="submit" loading={busy} disabled={!code.trim()}>
                  {t('twoStep.turnOn')}
                </Button>
                <Button
                  variant="subtle"
                  color="gray"
                  onClick={() => {
                    setStarted(null);
                    setCode('');
                    setError(null);
                  }}
                >
                  {t('common:cancel')}
                </Button>
              </Group>
            </Stack>
          </form>
        ) : (
          <Group gap="xs">
            {enabled ? (
              <Button size="xs" variant="default" color="red" onClick={() => setAsking('disable')}>
                {t('twoStep.turnOffButton')}
              </Button>
            ) : (
              <Button size="xs" variant="default" onClick={() => setAsking('start')}>
                {t('twoStep.setUp')}
              </Button>
            )}
          </Group>
        )}
      </Stack>
      <Modal
        opened={asking !== null}
        onClose={close}
        title={asking === 'disable' ? t('twoStep.turnOffTitle') : t('twoStep.setUpTitle')}
      >
        <form onSubmit={asking === 'disable' ? disable : start}>
          <Stack gap="sm">
            <Text size="sm">{asking === 'disable' ? t('twoStep.turnOffBody') : t('twoStep.setUpBody')}</Text>
            <PasswordInput
              label={t('account.password')}
              value={password}
              onChange={(e) => setPassword(e.currentTarget.value)}
              autoComplete="current-password"
              data-autofocus
              required
            />
            {error && (
              <Alert color="red" variant="light">
                {error}
              </Alert>
            )}
            <Group justify="flex-end">
              <Button variant="default" onClick={close}>
                {t('common:cancel')}
              </Button>
              <Button
                type="submit"
                loading={busy}
                disabled={!password}
                color={asking === 'disable' ? 'red' : undefined}
              >
                {asking === 'disable' ? t('twoStep.turnOffButton') : t('twoStep.continue')}
              </Button>
            </Group>
          </Stack>
        </form>
      </Modal>
      <Modal
        opened={recovery !== null}
        onClose={() => setRecovery(null)}
        title={t('twoStep.recoveryTitle')}
        closeOnClickOutside={false}
      >
        <Stack gap="sm">
          <Text size="sm">{t('twoStep.recoveryBody')}</Text>
          <SimpleGrid cols={2} spacing="xs">
            {recovery?.map((c) => (
              <Code key={c}>{c}</Code>
            ))}
          </SimpleGrid>
          <Group justify="space-between">
            <Button variant="default" onClick={() => navigator.clipboard?.writeText((recovery ?? []).join('\n'))}>
              {t('twoStep.copy')}
            </Button>
            <Button onClick={() => setRecovery(null)}>{t('twoStep.saved')}</Button>
          </Group>
        </Stack>
      </Modal>
    </Paper>
  );
}

interface BrowserSession {
  id: string;
  method: string;
  userAgent: string | null;
  createdAt: number;
  lastSeenAt: number;
  current: boolean;
}

/** "Chrome on Windows" from a user-agent string; the raw text if it isn't one we know. */
export function describeBrowser(ua: string | null): string | null {
  if (!ua) return null;
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /OPR\//.test(ua)
      ? 'Opera'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Chrome\//.test(ua)
          ? 'Chrome'
          : /Safari\//.test(ua)
            ? 'Safari'
            : null;
  const system = /Android/.test(ua)
    ? 'Android'
    : /iPhone|iPad/.test(ua)
      ? 'iOS'
      : /Windows/.test(ua)
        ? 'Windows'
        : /Mac OS X/.test(ua)
          ? 'macOS'
          : /Linux/.test(ua)
            ? 'Linux'
            : null;
  return browser && system ? `${browser} · ${system}` : (browser ?? system ?? ua.slice(0, 60));
}

export function SessionsSection() {
  const { t } = useTranslation(['auth', 'common']);
  const queryClient = useQueryClient();
  const q = useQuery({
    queryKey: ['me-sessions'],
    queryFn: () => api<{ sessions: BrowserSession[] }>('/api/me/sessions'),
  });
  const [busy, setBusy] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['me-sessions'] });
  const fail = (err: unknown) =>
    notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('common:unreachable') });

  const signOut = async (id: string) => {
    setBusy(id);
    try {
      await api(`/api/me/sessions/${id}`, { method: 'DELETE' });
      refresh();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
    }
  };
  const signOutOthers = async () => {
    setBusy('others');
    try {
      await api('/api/me/sessions/sign-out-others', { method: 'POST', body: {} });
      notifications.show({ message: t('sessions.signedOutOthers') });
      refresh();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
    }
  };

  const list = q.data?.sessions ?? [];
  if (!list.length) return null; // a proxy login has no sessions of its own
  const when = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <Paper withBorder p="md" radius="md">
      <Stack gap="sm">
        <div>
          <Title order={4}>{t('sessions.title')}</Title>
          <Text size="sm" c="dimmed">
            {t('sessions.hint')}
          </Text>
        </div>
        {list.map((s) => (
          <Group key={s.id} justify="space-between" wrap="nowrap" gap="sm">
            <div style={{ minWidth: 0 }}>
              <Group gap="xs">
                <Text size="sm" fw={500}>
                  {describeBrowser(s.userAgent) ?? t('sessions.unknown')}
                </Text>
                {s.current && (
                  <Badge size="xs" color="green" variant="light">
                    {t('sessions.thisOne')}
                  </Badge>
                )}
              </Group>
              <Text size="xs" c="dimmed">
                {t('sessions.times', { signedIn: when(s.createdAt), lastUsed: when(s.lastSeenAt) })}
              </Text>
            </div>
            {!s.current && (
              <Button size="xs" variant="subtle" color="red" loading={busy === s.id} onClick={() => signOut(s.id)}>
                {t('sessions.signOut')}
              </Button>
            )}
          </Group>
        ))}
        {list.length > 1 && (
          <Group>
            <Button size="xs" variant="default" loading={busy === 'others'} onClick={signOutOthers}>
              {t('sessions.signOutOthers')}
            </Button>
          </Group>
        )}
      </Stack>
    </Paper>
  );
}

interface Finding {
  id: string;
  level: 'warn' | 'info';
  count?: number;
}

/** Typed lookups: the translation keys can't be built from the finding's id. */
function findingText(t: TFunction<'auth'>, f: Finding): { title: string; body: string } {
  const count = f.count ?? 0;
  switch (f.id) {
    case 'plain_http_public':
      return { title: t('securityCheck.plain_http_public.title'), body: t('securityCheck.plain_http_public.body') };
    case 'proxy_range_wide':
      return { title: t('securityCheck.proxy_range_wide.title'), body: t('securityCheck.proxy_range_wide.body') };
    case 'admin_no_two_step':
      return {
        title: t('securityCheck.admin_no_two_step.title'),
        body: t('securityCheck.admin_no_two_step.body', { count }),
      };
    case 'password_only_public':
      return {
        title: t('securityCheck.password_only_public.title'),
        body: t('securityCheck.password_only_public.body'),
      };
    case 'password_and_sso':
      return { title: t('securityCheck.password_and_sso.title'), body: t('securityCheck.password_and_sso.body') };
    case 'open_without_sign_in':
      return {
        title: t('securityCheck.open_without_sign_in.title'),
        body: t('securityCheck.open_without_sign_in.body'),
      };
    default:
      return {
        title: t('securityCheck.tokens_no_expiry.title'),
        body: t('securityCheck.tokens_no_expiry.body', { count }),
      };
  }
}

export function SecurityCheck() {
  const { t } = useTranslation(['auth']);
  const q = useQuery({
    queryKey: ['admin-security-check'],
    queryFn: () => api<{ findings: Finding[] }>('/api/admin/security-check'),
  });
  if (!q.data) return null;
  const { findings } = q.data;
  return (
    <Paper withBorder p="md" radius="md">
      <Stack gap="sm">
        <div>
          <Title order={4}>{t('securityCheck.title')}</Title>
          <Text size="sm" c="dimmed">
            {t('securityCheck.hint')}
          </Text>
        </div>
        {findings.length === 0 && (
          <Alert color="green" variant="light">
            {t('securityCheck.allGood')}
          </Alert>
        )}
        {findings.map((f) => {
          const text = findingText(t, f);
          return (
            <Alert key={f.id} color={f.level === 'warn' ? 'orange' : 'blue'} variant="light" title={text.title}>
              {text.body}
            </Alert>
          );
        })}
      </Stack>
    </Paper>
  );
}
