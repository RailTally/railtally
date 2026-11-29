// Sign-in screen: local username/password and/or the configured OIDC provider.
// (Trusted-header logins never see this page: the proxy has already identified them.)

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

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) {
      setMessage('Enter your username and password.');
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      await api('/api/auth/login', { method: 'POST', body: { username, password } });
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
          {status?.oidc.map((p, i) => (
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
          {!!status?.oidc.length && local && <Divider label="or" labelPosition="center" />}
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
                  Sign in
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
