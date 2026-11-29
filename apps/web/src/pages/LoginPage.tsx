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
import { type FormEvent, useState } from 'react';
import { LogoMark } from '../components/Logo.tsx';
import { ApiError, api } from '../lib/api.ts';
import type { AuthStatus } from '../lib/auth.ts';

export function LoginPage({ status, error }: { status: AuthStatus | null; error: Error | null }) {
  const queryClient = useQueryClient();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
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
      setMessage('Enter your username and password.');
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const r = await api<{ linked: 'ok' | 'already' | 'in_use' | null }>('/api/auth/login', {
        method: 'POST',
        body: { username, password, ...(pendingLink ? { link: true } : {}) },
      });
      if (pendingLink && r.linked === 'ok') {
        notifications.show({
          color: 'green',
          message: `${pendingLink.providerName} is linked. You can sign in with it from now on.`,
        });
      } else if (r.linked === 'in_use') {
        notifications.show({
          color: 'red',
          autoClose: 10000,
          message: `That ${pendingLink?.providerName ?? 'sign-in'} belongs to another RailTally account, so it wasn't linked.`,
        });
      }
      await queryClient.invalidateQueries({ queryKey: ['auth-status'] });
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : 'Could not reach RailTally.');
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
            <Title order={3}>Sign in to RailTally</Title>
          </Stack>
          {error && <Alert color="red">RailTally isn't responding. Try again in a moment.</Alert>}
          {pendingLink && (
            <Alert color="blue" variant="light" title={`Link ${pendingLink.providerName}?`}>
              <Stack gap={6}>
                <Text size="sm">
                  Your {pendingLink.providerName} sign-in{who ? ` (${who})` : ''} isn't linked to a RailTally account
                  yet. Sign in below with your RailTally username and password to link it, and you can use{' '}
                  {pendingLink.providerName} from now on.
                </Text>
                <Text size="sm">
                  Not you, or no RailTally account? Ask an administrator for an invite.{' '}
                  <Anchor component="button" type="button" size="sm" onClick={dontLink}>
                    Don't link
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
                Continue with {p.name}
              </Button>
            ))}
          {!pendingLink && !!status?.oidc.length && local && <Divider label="or" labelPosition="center" />}
          {local && (
            <form onSubmit={submit} noValidate>
              <Stack gap="sm">
                <TextInput
                  label="Username"
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.currentTarget.value)}
                />
                <PasswordInput
                  label="Password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.currentTarget.value)}
                />
                {message && (
                  <Text c="red" size="sm">
                    {message}
                  </Text>
                )}
                <Button type="submit" loading={busy} fullWidth>
                  {pendingLink ? 'Sign in and link' : 'Sign in'}
                </Button>
                {/* Forgot password (decided 2026-11-28): RailTally never sends email, so there is
                    no reset link; an administrator sets a temporary password, and the server's
                    reset-password command covers a locked-out administrator. */}
                <Anchor component="button" type="button" size="sm" onClick={() => setForgot((v) => !v)}>
                  Forgot your password?
                </Anchor>
                {forgot && (
                  <Text size="sm" c="dimmed">
                    Ask an administrator of this RailTally to set a temporary password for you (Settings → Admin →
                    Accounts). You'll pick a new one when you sign in with it. If you're the administrator, see "Forgot
                    your password" in the RailTally setup guide: the server can make one for you.
                  </Text>
                )}
              </Stack>
            </form>
          )}
          {status && !local && !status.oidc.length && (
            <Text size="sm" c="dimmed">
              This server signs people in through its proxy. Open RailTally through that address.
            </Text>
          )}
        </Stack>
      </Paper>
    </Center>
  );
}
