// Your own account (decided 2026-11-28): change your password, and the screen someone sees
// after an administrator made their account or set a temporary password (they must pick
// their own before anything else). Ways to sign in (2026-11-29): link another provider by
// signing in with it, add or remove a password, remove a method (one that works is always
// kept). Browser logins only.

import {
  Alert,
  Badge,
  Button,
  Center,
  Group,
  Modal,
  Paper,
  PasswordInput,
  Stack,
  Text,
  TextInput,
  Title,
  Tooltip,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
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
        {username && (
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
        )}
      </Stack>
    </Paper>
  );
}

interface SignInMethod {
  id: string;
  provider: 'local' | 'oidc' | 'trusted_header';
  label: string;
  detail: string;
  usable: boolean;
  createdAt: number;
  canRemove: boolean;
}

interface SignInMethods {
  methods: SignInMethod[];
  canAddPassword: boolean;
  providers: { id: string; name: string }[];
  minPasswordLength: number;
}

const LINKED: Record<string, { color: string; message: string }> = {
  ok: { color: 'green', message: 'Linked. You can sign in with it from now on.' },
  already: { color: 'blue', message: 'That sign-in was already linked to your account.' },
  in_use: {
    color: 'red',
    message:
      'That sign-in belongs to another RailTally account. Remove it there first (Settings → Account), then link it here.',
  },
  failed: { color: 'red', message: "Linking didn't finish. Nothing was changed; try again." },
};

/** Settings → Account → Ways to sign in. */
export function SignInMethodsSection() {
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const q = useQuery({ queryKey: ['me-sign-in'], queryFn: () => api<SignInMethods>('/api/me/sign-in-methods') });
  const [busy, setBusy] = useState<string | null>(null);
  const [removing, setRemoving] = useState<SignInMethod | null>(null);
  const [addingPassword, setAddingPassword] = useState(false);

  // Back from linking a provider: say how it went once, then tidy the address.
  const linked = params.get('linked');
  useEffect(() => {
    if (!linked) return;
    const outcome = LINKED[linked] ?? LINKED.failed;
    if (outcome) notifications.show({ color: outcome.color, message: outcome.message, autoClose: 8000 });
    setParams({ tab: 'account' }, { replace: true });
  }, [linked, setParams]);

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['me-sign-in'] });
    queryClient.invalidateQueries({ queryKey: ['me-account'] });
  };
  const fail = (err: unknown) =>
    notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : 'Could not reach RailTally.' });

  const link = async (providerId: string) => {
    setBusy(providerId);
    try {
      const r = await api<{ redirectTo: string }>(`/api/me/sign-in-methods/oidc/${providerId}`, {
        method: 'POST',
        body: { returnTo: `${window.location.pathname}?tab=account` },
      });
      window.location.assign(r.redirectTo);
    } catch (err) {
      fail(err);
      setBusy(null);
    }
  };

  const remove = async (m: SignInMethod) => {
    setBusy(m.id);
    try {
      await api(`/api/me/sign-in-methods/${m.id}`, { method: 'DELETE' });
      notifications.show({ message: `${m.label} removed. You were signed out on your other devices.` });
      refresh();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
      setRemoving(null);
    }
  };

  if (!q.data) return null;
  const { methods, providers, canAddPassword, minPasswordLength } = q.data;
  return (
    <Paper withBorder p="md" radius="md">
      <Stack gap="sm">
        <div>
          <Title order={4}>Ways to sign in</Title>
          <Text size="sm" c="dimmed">
            Any of these opens your account. RailTally never matches accounts up by email address: to add one, sign in
            with it here.
          </Text>
        </div>
        {methods.map((m) => (
          <Group key={m.id} justify="space-between" wrap="nowrap" gap="sm">
            <div style={{ minWidth: 0 }}>
              <Group gap="xs">
                <Text size="sm" fw={500}>
                  {m.label}
                </Text>
                {!m.usable && (
                  <Badge size="xs" color="gray" variant="light">
                    Not available here now
                  </Badge>
                )}
              </Group>
              <Text size="xs" c="dimmed" truncate>
                {m.detail} · added {new Date(m.createdAt).toLocaleDateString(undefined, { dateStyle: 'medium' })}
              </Text>
            </div>
            <Tooltip label="Add another way to sign in first" disabled={m.canRemove}>
              <Button
                size="xs"
                variant="subtle"
                color="red"
                disabled={!m.canRemove}
                loading={busy === m.id}
                onClick={() => setRemoving(m)}
              >
                Remove
              </Button>
            </Tooltip>
          </Group>
        ))}
        {(providers.length > 0 || canAddPassword) && (
          <Group gap="xs">
            {providers.map((p) => (
              <Button key={p.id} size="xs" variant="default" loading={busy === p.id} onClick={() => link(p.id)}>
                Link {p.name}
              </Button>
            ))}
            {canAddPassword && !addingPassword && (
              <Button size="xs" variant="default" onClick={() => setAddingPassword(true)}>
                Add a password
              </Button>
            )}
          </Group>
        )}
        {addingPassword && (
          <AddPasswordForm
            minLength={minPasswordLength}
            onCancel={() => setAddingPassword(false)}
            onDone={() => {
              setAddingPassword(false);
              notifications.show({ message: 'Password added. You can sign in with your username and password now.' });
              refresh();
            }}
          />
        )}
      </Stack>
      <Modal opened={!!removing} onClose={() => setRemoving(null)} title={`Remove ${removing?.label ?? ''}?`}>
        <Stack gap="sm">
          <Text size="sm">
            You won't be able to sign in with it any more, and you'll be signed out on your other devices. You can link
            it again later.
          </Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setRemoving(null)}>
              Keep it
            </Button>
            <Button color="red" loading={!!busy} onClick={() => removing && remove(removing)}>
              Remove
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Paper>
  );
}

function AddPasswordForm({
  minLength,
  onCancel,
  onDone,
}: {
  minLength: number;
  onCancel: () => void;
  onDone: () => void;
}) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (password.length < minLength) return setError(`Use at least ${minLength} characters.`);
    if (password !== again) return setError("The passwords don't match.");
    setBusy(true);
    setError(null);
    try {
      await api('/api/me/sign-in-methods/password', { method: 'POST', body: { username, password } });
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not reach RailTally.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit}>
      <Stack gap="sm" maw={360}>
        <TextInput
          label="Username"
          description="Letters, numbers, . _ -"
          value={username}
          onChange={(e) => setUsername(e.currentTarget.value)}
          autoComplete="username"
          required
        />
        <PasswordInput
          label="Password"
          description={`At least ${minLength} characters.`}
          value={password}
          onChange={(e) => setPassword(e.currentTarget.value)}
          autoComplete="new-password"
          required
        />
        <PasswordInput
          label="Password again"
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
        <Group gap="xs">
          <Button type="submit" loading={busy} disabled={!username || !password || !again}>
            Add password
          </Button>
          <Button variant="subtle" color="gray" onClick={onCancel}>
            Cancel
          </Button>
        </Group>
      </Stack>
    </form>
  );
}
