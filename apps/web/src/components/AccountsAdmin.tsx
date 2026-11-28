// Settings → Admin → Accounts (decided 2026-11-28). Administrators see every account on this
// RailTally, create password accounts without an invite link (with a temporary password the
// person must change at their first sign-in, optionally straight into a collection they own),
// set a temporary password for someone who forgot theirs, and make or remove administrators
// (there is always at least one). Browser login only; never API tokens or Claude.

import {
  ActionIcon,
  Badge,
  Button,
  CopyButton,
  Group,
  Paper,
  Select,
  Stack,
  Switch,
  Table,
  Text,
  TextInput,
  Title,
  Tooltip,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconCheck, IconCopy, IconKey, IconRefresh } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiError, api } from '../lib/api.ts';
import { useAuthStatus, useCollections } from '../lib/auth.ts';

interface AccountRow {
  id: string;
  displayName: string;
  email: string | null;
  isInstanceAdmin: boolean;
  mustChangePassword: boolean;
  username: string | null;
  signIn: string[];
  collections: number;
  lastLoginAt: number | null;
  disabledAt: number | null;
}

interface AccountsData {
  accounts: AccountRow[];
  canCreate: boolean;
  minPasswordLength: number;
}

const SIGN_IN: Record<string, string> = { local: 'Password', oidc: 'Single sign-on', trusted_header: 'Proxy' };
const ROLES = [
  { value: 'owner', label: 'Owner' },
  { value: 'editor', label: 'Editor' },
  { value: 'viewer', label: 'Viewer' },
];

/** A temporary password that is easy to read out or type: 3 groups of 4, no look-alike characters. */
function tempPassword(): string {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  const s = Array.from(bytes, (b) => chars[b % chars.length]).join('');
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`;
}

function CopyPassword({ value }: { value: string }) {
  return (
    <CopyButton value={value}>
      {({ copied, copy }) => (
        <Tooltip label={copied ? 'Copied' : 'Copy'}>
          <ActionIcon variant="subtle" color="gray" onClick={copy} aria-label="Copy the password">
            {copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
          </ActionIcon>
        </Tooltip>
      )}
    </CopyButton>
  );
}

export function AccountsAdmin({ collectionId }: { collectionId: string }) {
  const queryClient = useQueryClient();
  const me = useAuthStatus().data?.user;
  const collections = useCollections(true);
  const key = ['admin-accounts'];
  const accounts = useQuery({ queryKey: key, queryFn: () => api<AccountsData>('/api/admin/accounts') });
  const owned = (collections.data ?? []).filter((c) => c.role === 'owner');

  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState(tempPassword);
  const [joinId, setJoinId] = useState<string | null>(collectionId);
  const [role, setRole] = useState<string>('editor');
  const [made, setMade] = useState<{ username: string; password: string } | null>(null);
  const [resetFor, setResetFor] = useState<{ id: string; name: string; password: string } | null>(null);
  const [resetDone, setResetDone] = useState<{ name: string; password: string } | null>(null);

  const call = async (fn: () => Promise<unknown>, done?: string) => {
    try {
      await fn();
      await queryClient.invalidateQueries({ queryKey: key });
      if (done) notifications.show({ message: done });
      return true;
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : 'Could not do that.' });
      return false;
    }
  };

  if (!accounts.data) return null;
  const { canCreate, minPasswordLength } = accounts.data;
  const list = accounts.data.accounts;

  const create = async () => {
    const name = username.trim().toLowerCase();
    const ok = await call(() =>
      api('/api/admin/accounts', {
        method: 'POST',
        body: {
          username,
          password,
          ...(displayName.trim() ? { displayName: displayName.trim() } : {}),
          ...(joinId ? { collectionId: joinId, role } : {}),
        },
      }),
    );
    if (ok) {
      setMade({ username: name, password });
      setUsername('');
      setDisplayName('');
      setPassword(tempPassword());
      await queryClient.invalidateQueries({ queryKey: ['people'] });
    }
  };

  return (
    <Stack gap="md">
      <Paper withBorder p="md" radius="md">
        <Stack gap="sm">
          <div>
            <Title order={4}>Accounts</Title>
            <Text size="sm" c="dimmed">
              Everyone who can sign in to this RailTally. Administrators manage the whole install (backups, these
              accounts, the reset); there is always at least one.
            </Text>
          </div>
          <Table.ScrollContainer minWidth={560}>
            <Table verticalSpacing="xs">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Name</Table.Th>
                  <Table.Th>Signs in with</Table.Th>
                  <Table.Th>Collections</Table.Th>
                  <Table.Th>Last signed in</Table.Th>
                  <Table.Th>Administrator</Table.Th>
                  <Table.Th />
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {list.map((a) => (
                  <Table.Tr key={a.id}>
                    <Table.Td>
                      <Text size="sm">
                        {a.displayName}
                        {a.id === me?.id && (
                          <Badge size="xs" variant="light" ml={6}>
                            You
                          </Badge>
                        )}
                        {a.disabledAt !== null && (
                          <Badge size="xs" color="gray" variant="light" ml={6}>
                            Turned off
                          </Badge>
                        )}
                      </Text>
                      {a.mustChangePassword && (
                        <Text size="xs" c="dimmed">
                          Has a temporary password
                        </Text>
                      )}
                    </Table.Td>
                    <Table.Td>
                      <Text size="sm">
                        {a.signIn.map((s) => SIGN_IN[s] ?? s).join(', ')}
                        {a.username && (
                          <Text span size="xs" c="dimmed">
                            {' '}
                            ({a.username})
                          </Text>
                        )}
                      </Text>
                    </Table.Td>
                    <Table.Td>
                      <Text size="sm">{a.collections}</Text>
                    </Table.Td>
                    <Table.Td>
                      <Text size="sm" c="dimmed">
                        {a.lastLoginAt ? new Date(a.lastLoginAt).toLocaleDateString() : 'Never'}
                      </Text>
                    </Table.Td>
                    <Table.Td>
                      <Switch
                        checked={a.isInstanceAdmin}
                        aria-label={`${a.displayName} is an administrator`}
                        disabled={a.disabledAt !== null}
                        onChange={(e) => {
                          const on = e.currentTarget.checked;
                          void call(
                            () =>
                              api(`/api/admin/accounts/${a.id}`, { method: 'PATCH', body: { isInstanceAdmin: on } }),
                            on
                              ? `${a.displayName} is now an administrator.`
                              : `${a.displayName} is no longer an administrator.`,
                          ).then((ok) => {
                            if (ok && a.id === me?.id && !on) window.location.assign('/');
                          });
                        }}
                      />
                    </Table.Td>
                    <Table.Td ta="right">
                      {a.username && a.id !== me?.id && (
                        <Tooltip label="Set a temporary password">
                          <ActionIcon
                            variant="subtle"
                            color="gray"
                            aria-label={`Set a temporary password for ${a.displayName}`}
                            onClick={() => {
                              setResetDone(null);
                              setResetFor({ id: a.id, name: a.displayName, password: tempPassword() });
                            }}
                          >
                            <IconKey size={14} />
                          </ActionIcon>
                        </Tooltip>
                      )}
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>

          {resetFor && (
            <Paper withBorder p="sm" bg="var(--mantine-color-default-hover)">
              <Stack gap="xs">
                <Text size="sm" fw={500}>
                  Temporary password for {resetFor.name}
                </Text>
                <Text size="xs" c="dimmed">
                  They'll be signed out everywhere and asked to pick their own password when they sign in with this.
                </Text>
                <Group align="flex-end" gap="xs">
                  <TextInput
                    value={resetFor.password}
                    onChange={(e) => setResetFor({ ...resetFor, password: e.currentTarget.value })}
                    w={220}
                    aria-label="Temporary password"
                  />
                  <CopyPassword value={resetFor.password} />
                  <Button
                    disabled={resetFor.password.length < minPasswordLength}
                    onClick={async () => {
                      const ok = await call(() =>
                        api(`/api/admin/accounts/${resetFor.id}/password`, {
                          method: 'POST',
                          body: { password: resetFor.password },
                        }),
                      );
                      if (ok) {
                        setResetDone({ name: resetFor.name, password: resetFor.password });
                        setResetFor(null);
                      }
                    }}
                  >
                    Set it
                  </Button>
                  <Button variant="subtle" color="gray" onClick={() => setResetFor(null)}>
                    Cancel
                  </Button>
                </Group>
              </Stack>
            </Paper>
          )}
          {resetDone && (
            <Text size="sm">
              {resetDone.name}'s temporary password is <b>{resetDone.password}</b>
              <CopyPassword value={resetDone.password} />. Give it to them; it isn't shown again.
            </Text>
          )}
        </Stack>
      </Paper>

      <Paper withBorder p="md" radius="md">
        <Stack gap="sm">
          <div>
            <Title order={4}>Create an account</Title>
            <Text size="sm" c="dimmed">
              For someone who'll sign in with a username and password, without sending an invite link. They pick their
              own password the first time they sign in.
            </Text>
          </div>
          {canCreate ? (
            <>
              <Group align="flex-end" wrap="wrap">
                <TextInput
                  label="Username"
                  placeholder="sam"
                  value={username}
                  onChange={(e) => setUsername(e.currentTarget.value)}
                  w={180}
                  autoComplete="off"
                />
                <TextInput
                  label="Name shown in the app"
                  placeholder="Sam Rivera"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.currentTarget.value)}
                  w={200}
                />
                <TextInput
                  label="Temporary password"
                  value={password}
                  onChange={(e) => setPassword(e.currentTarget.value)}
                  w={200}
                  autoComplete="off"
                  rightSection={
                    <ActionIcon
                      variant="subtle"
                      color="gray"
                      aria-label="Make a new temporary password"
                      onClick={() => setPassword(tempPassword())}
                    >
                      <IconRefresh size={14} />
                    </ActionIcon>
                  }
                />
              </Group>
              <Group align="flex-end" wrap="wrap">
                <Select
                  label="Add them to"
                  placeholder="No collection yet"
                  data={owned.map((c) => ({ value: c.id, label: c.name }))}
                  value={joinId}
                  onChange={setJoinId}
                  clearable
                  w={220}
                />
                {joinId && (
                  <Select
                    label="As"
                    data={ROLES}
                    value={role}
                    allowDeselect={false}
                    onChange={(v) => setRole(v ?? 'editor')}
                    w={140}
                  />
                )}
                <Button disabled={!username.trim() || password.length < minPasswordLength} onClick={create}>
                  Create account
                </Button>
              </Group>
              <Text size="xs" c="dimmed">
                You can only add them to collections you own. Without one, they can still create their own, or a
                collection owner can add them later under People.
              </Text>
              {made && (
                <Paper withBorder p="sm" bg="var(--mantine-color-default-hover)">
                  <Group gap={4}>
                    <Text size="sm">
                      Created <b>{made.username}</b> with the temporary password <b>{made.password}</b>
                    </Text>
                    <CopyPassword value={made.password} />
                  </Group>
                  <Text size="xs" c="dimmed">
                    Give these to them; the password isn't shown again.
                  </Text>
                </Paper>
              )}
            </>
          ) : (
            <Text size="sm" c="dimmed">
              Password sign-in is turned off on this RailTally, so new people join with an invite link (Settings →
              People) and sign in through single sign-on.
            </Text>
          )}
        </Stack>
      </Paper>
    </Stack>
  );
}
