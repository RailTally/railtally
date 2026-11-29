// An invite link (decided 2026-11-28): /invite/<secret>. Shown whether or not you're signed in.
// Signed in: join with one click. Not signed in: continue with single sign-on (you come back
// here and an account is made from that sign-in), sign in with your username, or create one.

import {
  Alert,
  Button,
  Center,
  Divider,
  Loader,
  Paper,
  PasswordInput,
  SegmentedControl,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { LogoMark } from '../components/Logo.tsx';
import { ApiError, api } from '../lib/api.ts';

interface InviteInfo {
  collectionName: string;
  role: 'editor' | 'viewer';
  invitedBy: string;
  problem: 'used' | 'expired' | 'revoked' | null;
  user: { displayName: string } | null;
  pendingIdentity: { displayName: string | null; email: string | null } | null;
  modes: string[];
  oidc: { id: string; name: string; loginUrl: string }[];
}

const ROLE_TEXT = { editor: 'an editor (can add and change items)', viewer: 'a viewer (can look, not change)' };
const PROBLEM_TEXT = {
  used: 'This invite link has already been used.',
  expired: 'This invite link has expired. Ask for a new one.',
  revoked: 'This invite link was cancelled.',
};

export function InvitePage() {
  const token = window.location.pathname.split('/invite/')[1]?.split(/[/?#]/)[0] ?? '';
  const info = useQuery({
    queryKey: ['invite', token],
    queryFn: () => api<InviteInfo>(`/api/invites/${token}`),
    retry: false,
  });
  const [tab, setTab] = useState<'create' | 'signin'>('create');
  const [displayName, setDisplayName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const accept = async (body: Record<string, unknown> = {}) => {
    const { collectionId } = await api<{ collectionId: string }>(`/api/invites/${token}/accept`, {
      method: 'POST',
      body,
    });
    window.location.assign(`/c/${collectionId}`);
  };
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMessage(null);
    try {
      await fn();
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : 'Could not reach RailTally.');
      setBusy(false);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      if (tab === 'signin') {
        await api('/api/auth/login', { method: 'POST', body: { username, password } });
        await accept();
      } else {
        await accept({ username, password, displayName });
      }
    });
  };

  const i = info.data;
  const local = i?.modes.includes('local') ?? false;
  return (
    <Center mih="100vh" p="md">
      <Paper withBorder p="xl" w={400} radius="md">
        <Stack gap="md">
          <Stack gap={4} align="center">
            <LogoMark size={44} />
            <Title order={3} ta="center">
              {i ? `Join ${i.collectionName}` : 'RailTally invite'}
            </Title>
          </Stack>
          {info.isPending && <Loader mx="auto" />}
          {info.isError && <Alert color="red">This invite link isn't valid. Check you have the whole link.</Alert>}
          {i?.problem && <Alert color="orange">{PROBLEM_TEXT[i.problem]}</Alert>}
          {i && !i.problem && (
            <>
              <Text size="sm" ta="center">
                {i.invitedBy} invited you to join <b>{i.collectionName}</b> as {ROLE_TEXT[i.role]}.
              </Text>
              {i.user ? (
                <Button loading={busy} onClick={() => run(() => accept())}>
                  Join as {i.user.displayName}
                </Button>
              ) : i.pendingIdentity ? (
                <Button loading={busy} onClick={() => run(() => accept())}>
                  Join as {i.pendingIdentity.displayName ?? i.pendingIdentity.email ?? 'you'}
                </Button>
              ) : (
                <>
                  {i.oidc.map((p, n) => (
                    <Button
                      key={p.id}
                      component="a"
                      href={`${p.loginUrl}?returnTo=${encodeURIComponent(`/invite/${token}`)}`}
                      variant={local || n > 0 ? 'default' : 'filled'}
                      fullWidth
                    >
                      Continue with {p.name}
                    </Button>
                  ))}
                  {!!i.oidc.length && local && <Divider label="or" labelPosition="center" />}
                  {local && (
                    <form onSubmit={submit} noValidate>
                      <Stack gap="sm">
                        <SegmentedControl
                          value={tab}
                          onChange={(v) => setTab(v as 'create' | 'signin')}
                          data={[
                            { value: 'create', label: 'Create an account' },
                            { value: 'signin', label: 'I have an account' },
                          ]}
                        />
                        {tab === 'create' && (
                          <TextInput
                            label="Your name"
                            placeholder="As others will see it"
                            value={displayName}
                            onChange={(e) => setDisplayName(e.currentTarget.value)}
                          />
                        )}
                        <TextInput
                          label="Username"
                          autoComplete="username"
                          value={username}
                          onChange={(e) => setUsername(e.currentTarget.value)}
                        />
                        <PasswordInput
                          label="Password"
                          autoComplete={tab === 'create' ? 'new-password' : 'current-password'}
                          value={password}
                          onChange={(e) => setPassword(e.currentTarget.value)}
                        />
                        <Button type="submit" loading={busy}>
                          {tab === 'create' ? 'Create account and join' : 'Sign in and join'}
                        </Button>
                      </Stack>
                    </form>
                  )}
                </>
              )}
              {message && (
                <Text c="red" size="sm">
                  {message}
                </Text>
              )}
            </>
          )}
        </Stack>
      </Paper>
    </Center>
  );
}
