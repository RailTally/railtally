// Sign-in screen: local username/password and/or the configured OIDC providers.
// (Trusted-header logins never see this page: the proxy has already identified them.)
// After a single sign-on that has no account yet, it offers to link it: sign in with your
// password and both open the same account from then on (decided 2026-11-29).

import {
  Alert,
  Anchor,
  Button,
  Center,
  Divider,
  Paper,
  PasswordInput,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DemoStartCard } from '../components/Demo.tsx';
import { LogoMark } from '../components/Logo.tsx';
import { announceFirstPage } from '../components/RouteAnnouncer.tsx';
import { ApiError, api } from '../lib/api.ts';
import type { AuthStatus } from '../lib/auth.ts';
import { usePageTitle } from '../lib/page-title.ts';

export function LoginPage({ status, error }: { status: AuthStatus | null; error: Error | null }) {
  const queryClient = useQueryClient();
  const { t } = useTranslation(['auth', 'common']);
  usePageTitle(t('login.title'));
  // The app's first page after signing in is read out (the app doesn't reload in between).
  useEffect(() => announceFirstPage(), []);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  // Set once the password was right but the account also needs its authenticator code.
  const [needCode, setNeedCode] = useState(false);
  const [code, setCode] = useState('');
  const [forgot, setForgot] = useState(false);
  const local = status?.modes.includes('local') ?? false;
  const pendingLink = local ? (status?.pendingLink ?? null) : null;
  const who = pendingLink ? (pendingLink.email ?? pendingLink.displayName) : null;

  const dontLink = async () => {
    await api('/api/auth/pending-link', { method: 'DELETE' }).catch(() => {});
    await queryClient.invalidateQueries({ queryKey: ['auth-status'] });
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) {
      setMessage(t('login.needBoth'));
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const r = await api<{ linked: 'ok' | 'already' | 'in_use' | 'change_password_first' | null }>('/api/auth/login', {
        method: 'POST',
        body: { username, password, ...(needCode ? { code } : {}), ...(pendingLink ? { link: true } : {}) },
      });
      if (pendingLink && r.linked === 'ok') {
        notifications.show({
          color: 'green',
          message: t('login.linked', { provider: pendingLink.providerName }),
        });
      } else if (r.linked === 'change_password_first') {
        notifications.show({
          color: 'yellow',
          autoClose: 10000,
          message: t('login.linkAfterPassword', { provider: pendingLink?.providerName ?? t('login.aSignIn') }),
        });
      } else if (r.linked === 'in_use') {
        notifications.show({
          color: 'red',
          autoClose: 10000,
          message: t('login.linkInUse', { provider: pendingLink?.providerName ?? t('login.aSignIn') }),
        });
      }
      // Signed in from "Sign in as someone else": back into the app.
      if (window.location.pathname === '/login') {
        window.location.assign('/');
        return;
      }
      await queryClient.invalidateQueries({ queryKey: ['auth-status'] });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'code_required') {
        setNeedCode(true);
        setMessage(null);
      } else {
        setMessage(err instanceof ApiError ? err.message : t('common:unreachable'));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Center mih="100vh" p="md">
      <Paper withBorder p="xl" w={360} radius="md">
        <Stack gap="md">
          <Stack gap={4} align="center">
            <LogoMark size={44} />
            <Title order={3}>{t('login.title')}</Title>
          </Stack>
          {error && <Alert color="red">{t('login.notResponding')}</Alert>}
          <DemoStartCard status={status} />
          {status?.demo?.enabled && <Divider label={t('demo.orSignIn')} labelPosition="center" />}
          {pendingLink && (
            <Alert color="blue" variant="light" title={t('login.linkTitle', { provider: pendingLink.providerName })}>
              <Stack gap={6}>
                <Text size="sm">
                  {who
                    ? t('login.linkBodyWho', { provider: pendingLink.providerName, who })
                    : t('login.linkBody', { provider: pendingLink.providerName })}
                </Text>
                <Text size="sm">
                  {t('login.notYou')}{' '}
                  <Anchor component="button" type="button" size="sm" onClick={dontLink}>
                    {t('login.dontLink')}
                  </Anchor>
                </Text>
              </Stack>
            </Alert>
          )}
          {!pendingLink &&
            status?.oidc.map((p, i) => (
              <Button
                key={p.id}
                component="a"
                href={p.loginUrl}
                variant={local || i > 0 ? 'default' : 'filled'}
                fullWidth
              >
                {t('login.continueWith', { provider: p.name })}
              </Button>
            ))}
          {!pendingLink && !!status?.oidc.length && local && <Divider label={t('login.or')} labelPosition="center" />}
          {local && (
            <form onSubmit={submit} noValidate>
              <Stack gap="sm">
                <TextInput
                  label={t('login.username')}
                  autoComplete="username"
                  value={username}
                  onChange={(e) => {
                    setUsername(e.currentTarget.value);
                    setNeedCode(false);
                    setCode('');
                  }}
                />
                <PasswordInput
                  label={t('login.password')}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.currentTarget.value)}
                />
                {needCode && (
                  <TextInput
                    label={t('login.codeLabel')}
                    description={t('login.codeHint')}
                    value={code}
                    onChange={(e) => setCode(e.currentTarget.value)}
                    inputMode="text"
                    autoComplete="one-time-code"
                    data-autofocus
                    autoFocus
                  />
                )}
                {message && (
                  <Text c="red" size="sm">
                    {message}
                  </Text>
                )}
                <Button type="submit" loading={busy} fullWidth>
                  {pendingLink ? t('login.signInAndLink') : t('login.signIn')}
                </Button>
                {/* Forgot password (decided 2026-11-28): RailTally never sends email, so there is
                    no reset link; an administrator sets a temporary password, and the server's
                    reset-password command covers a locked-out administrator. */}
                <Anchor component="button" type="button" size="sm" onClick={() => setForgot((v) => !v)}>
                  {t('login.forgot')}
                </Anchor>
                {forgot && (
                  <Text size="sm" c="dimmed">
                    {t('login.forgotHelp')}
                  </Text>
                )}
              </Stack>
            </form>
          )}
          {status && !local && !status.oidc.length && (
            <Text size="sm" c="dimmed">
              {t('login.proxyOnly')}
            </Text>
          )}
          {status?.openedAs && status.user && (
            <Anchor
              href="/"
              size="sm"
              ta="center"
              onClick={async (e) => {
                // Forget a single sign-on waiting to be linked, or this page comes straight back.
                e.preventDefault();
                if (pendingLink) await api('/api/auth/pending-link', { method: 'DELETE' }).catch(() => {});
                window.location.assign('/');
              }}
            >
              {t('login.backTo', { name: status.user.displayName })}
            </Anchor>
          )}
        </Stack>
      </Paper>
    </Center>
  );
}
