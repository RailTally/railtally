// Your own account (decided 2026-11-28): change your password, and the screen someone sees
// after an administrator made their account or set a temporary password (they must pick
// their own before anything else). Browser logins only.

import { Alert, Button, Center, Paper, PasswordInput, Stack, Text, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { ApiError, api } from '../lib/api.ts';
import { forgetOfflineSignIn, type User } from '../lib/auth.ts';
import { LogoMark } from './Logo.tsx';

interface AccountInfo {
  user: User;
  username: string | null;
  minPasswordLength: number;
}

export const useAccountInfo = () =>
  useQuery({ queryKey: ['me-account'], queryFn: () => api<AccountInfo>('/api/me/account') });

function ChangePasswordForm({
  minLength,
  temporary,
  onDone,
}: {
  minLength: number;
  temporary: boolean;
  onDone: () => void;
}) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (next.length < minLength) return setError(`Use at least ${minLength} characters.`);
    if (next !== again) return setError("The new passwords don't match.");
    setBusy(true);
    setError(null);
    try {
      await api('/api/me/password', { method: 'POST', body: { currentPassword: current, newPassword: next } });
      setCurrent('');
      setNext('');
      setAgain('');
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not reach RailTally.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit}>
      <Stack gap="sm">
        <PasswordInput
          label={temporary ? 'Temporary password' : 'Current password'}
          value={current}
          onChange={(e) => setCurrent(e.currentTarget.value)}
          autoComplete="current-password"
          required
        />
        <PasswordInput
          label="New password"
          description={`At least ${minLength} characters.`}
          value={next}
          onChange={(e) => setNext(e.currentTarget.value)}
          autoComplete="new-password"
          required
        />
        <PasswordInput
          label="New password again"
          value={again}
          onChange={(e) => setAgain(e.currentTarget.value)}
          autoComplete="new-password"
          required
        />
        {error && (
          <Alert color="red" variant="light">
            {error}
          </Alert>
        )}
        <Button type="submit" loading={busy} disabled={!current || !next || !again} w="fit-content">
          {temporary ? 'Save and continue' : 'Change password'}
        </Button>
      </Stack>
    </form>
  );
}

/** Shown instead of the app until someone with a temporary password picks their own. */
export function PickPasswordPage({ user }: { user: User }) {
  const queryClient = useQueryClient();
  const info = useAccountInfo();
  const signOut = async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
    forgetOfflineSignIn();
    window.location.assign('/');
  };
  return (
    <Center mih="100vh" p="md">
      <Paper withBorder p="xl" w={380} radius="md">
        <Stack gap="md">
          <LogoMark size={40} />
          <div>
            <Title order={3}>Pick your own password</Title>
            <Text size="sm" c="dimmed">
              Welcome, {user.displayName}. An administrator gave you a temporary password. Choose one only you know
              before you carry on.
            </Text>
          </div>
          {info.data && (
            <ChangePasswordForm
              minLength={info.data.minPasswordLength}
              temporary
              onDone={() => queryClient.invalidateQueries({ queryKey: ['auth-status'] })}
            />
          )}
          <Button variant="subtle" color="gray" onClick={signOut} w="fit-content">
            Sign out
          </Button>
        </Stack>
      </Paper>
    </Center>
  );
}

/** Settings → Account. */
export function AccountSection() {
  const info = useAccountInfo();
  if (!info.data) return null;
  const { user, username, minPasswordLength } = info.data;
  return (
    <Paper withBorder p="md" radius="md">
      <Stack gap="sm">
        <div>
          <Title order={4}>Your account</Title>
          <Text size="sm" c="dimmed">
            {user.displayName}
            {username ? ` · signs in as ${username}` : ''}
            {user.isInstanceAdmin ? ' · administrator' : ''}
          </Text>
        </div>
        {username ? (
          <>
            <Text size="sm" fw={500}>
              Change password
            </Text>
            <Text size="xs" c="dimmed">
              Signs you out on your other devices.
            </Text>
            <ChangePasswordForm
              minLength={minPasswordLength}
              temporary={false}
              onDone={() => notifications.show({ message: 'Password changed.' })}
            />
          </>
        ) : (
          <Text size="sm" c="dimmed">
            You sign in through single sign-on, so your password is managed there.
          </Text>
        )}
      </Stack>
    </Paper>
  );
}
