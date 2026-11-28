// Settings → People (decided 2026-11-28): who's in this collection and what they can do.
// Owners change roles, remove people, add someone who already has an account, and make
// invite links (editor or viewer; one use; 7 days). Anyone can leave, except the last owner.

import { ActionIcon, Badge, Button, CopyButton, Group, Paper, Select, Stack, Table, Text, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconCheck, IconCopy, IconX } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiError, api } from '../lib/api.ts';

type Role = 'owner' | 'editor' | 'viewer';

interface PeopleData {
  you: { userId: string; role: Role };
  members: { userId: string; displayName: string; email: string | null; role: Role; signIn: string[] }[];
  invites: { id: string; role: 'editor' | 'viewer'; createdAt: number; expiresAt: number; createdBy: string }[];
}

const ROLE_OPTIONS = [
  { value: 'owner', label: 'Owner (everything, incl. people)' },
  { value: 'editor', label: 'Editor (add and change items)' },
  { value: 'viewer', label: 'Viewer (look only)' },
];
const ROLE_LABEL: Record<Role, string> = { owner: 'Owner', editor: 'Editor', viewer: 'Viewer' };

export function People({ collectionId }: { collectionId: string }) {
  const queryClient = useQueryClient();
  const key = ['people', collectionId];
  const people = useQuery({
    queryKey: key,
    queryFn: () => api<PeopleData>(`/api/collections/${collectionId}/people`),
  });
  const isOwner = people.data?.you.role === 'owner';
  const accounts = useQuery({
    queryKey: ['accounts'],
    queryFn: async () => (await api<{ accounts: { id: string; displayName: string }[] }>('/api/accounts')).accounts,
    enabled: isOwner,
  });
  const [inviteRole, setInviteRole] = useState<'editor' | 'viewer'>('editor');
  const [newLink, setNewLink] = useState<string | null>(null);
  const [addId, setAddId] = useState<string | null>(null);
  const [addRole, setAddRole] = useState<Role>('editor');

  const call = async (fn: () => Promise<unknown>, done?: string) => {
    try {
      await fn();
      await queryClient.invalidateQueries({ queryKey: key });
      if (done) notifications.show({ message: done });
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : 'Could not do that.' });
    }
  };
  const base = `/api/collections/${collectionId}`;

  if (!people.data) return null;
  const { you, members, invites } = people.data;
  const memberIds = new Set(members.map((m) => m.userId));
  const addable = (accounts.data ?? []).filter((a) => !memberIds.has(a.id));

  return (
    <Stack gap="md">
      <Paper withBorder p="md" radius="md">
        <Stack gap="sm">
          <Title order={4}>People</Title>
          <Table>
            <Table.Tbody>
              {members.map((m) => (
                <Table.Tr key={m.userId}>
                  <Table.Td>
                    <Text size="sm">
                      {m.displayName}
                      {m.userId === you.userId && (
                        <Badge size="xs" variant="light" ml={6}>
                          You
                        </Badge>
                      )}
                    </Text>
                    {m.email && (
                      <Text size="xs" c="dimmed">
                        {m.email}
                      </Text>
                    )}
                  </Table.Td>
                  <Table.Td w={260}>
                    {isOwner ? (
                      <Select
                        size="xs"
                        aria-label={`Role for ${m.displayName}`}
                        data={ROLE_OPTIONS}
                        value={m.role}
                        allowDeselect={false}
                        onChange={(v) =>
                          v &&
                          v !== m.role &&
                          call(
                            () => api(`${base}/people/${m.userId}`, { method: 'PATCH', body: { role: v } }),
                            `${m.displayName} is now ${ROLE_LABEL[v as Role].toLowerCase()}.`,
                          )
                        }
                      />
                    ) : (
                      <Text size="sm">{ROLE_LABEL[m.role]}</Text>
                    )}
                  </Table.Td>
                  <Table.Td w={110} ta="right">
                    {m.userId === you.userId ? (
                      <Button
                        size="compact-xs"
                        variant="subtle"
                        color="red"
                        onClick={() =>
                          call(async () => {
                            await api(`${base}/people/${m.userId}`, { method: 'DELETE' });
                            window.location.assign('/');
                          })
                        }
                      >
                        Leave
                      </Button>
                    ) : (
                      isOwner && (
                        <Button
                          size="compact-xs"
                          variant="subtle"
                          color="red"
                          onClick={() =>
                            call(
                              () => api(`${base}/people/${m.userId}`, { method: 'DELETE' }),
                              `${m.displayName} removed.`,
                            )
                          }
                        >
                          Remove
                        </Button>
                      )
                    )}
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
          <Text size="xs" c="dimmed">
            A collection always keeps at least one owner. Leaving takes you out of this collection only.
          </Text>
        </Stack>
      </Paper>

      {isOwner && (
        <Paper withBorder p="md" radius="md">
          <Stack gap="sm">
            <div>
              <Title order={4}>Invite someone</Title>
              <Text size="sm" c="dimmed">
                Make a link and send it (email, message). It works once, for 7 days. They sign in or create an account,
                and join with the role you pick.
              </Text>
            </div>
            <Group align="flex-end">
              <Select
                label="They can"
                data={ROLE_OPTIONS.filter((o) => o.value !== 'owner')}
                value={inviteRole}
                allowDeselect={false}
                onChange={(v) => setInviteRole((v ?? 'editor') as 'editor' | 'viewer')}
                w={280}
              />
              <Button
                onClick={() =>
                  call(async () => {
                    const r = await api<{ link: string }>(`${base}/invites`, {
                      method: 'POST',
                      body: { role: inviteRole },
                    });
                    setNewLink(r.link);
                  })
                }
              >
                Make an invite link
              </Button>
            </Group>
            {newLink && (
              <Paper withBorder p="sm" bg="var(--mantine-color-default-hover)">
                <Group justify="space-between" wrap="nowrap">
                  <Text size="sm" style={{ wordBreak: 'break-all' }}>
                    {newLink}
                  </Text>
                  <CopyButton value={newLink}>
                    {({ copied, copy }) => (
                      <Button
                        size="xs"
                        variant="light"
                        leftSection={copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
                        onClick={copy}
                      >
                        {copied ? 'Copied' : 'Copy'}
                      </Button>
                    )}
                  </CopyButton>
                </Group>
                <Text size="xs" c="dimmed" mt={4}>
                  Copy it now: for safety it isn't shown again.
                </Text>
              </Paper>
            )}
            {invites.length > 0 && (
              <Stack gap={4}>
                <Text size="sm" fw={500}>
                  Links not used yet
                </Text>
                {invites.map((inv) => (
                  <Group key={inv.id} justify="space-between" wrap="nowrap">
                    <Text size="sm">
                      {ROLE_LABEL[inv.role]} · made by {inv.createdBy} · expires{' '}
                      {new Date(inv.expiresAt).toLocaleDateString()}
                    </Text>
                    <ActionIcon
                      variant="subtle"
                      color="gray"
                      aria-label="Cancel this link"
                      onClick={() =>
                        call(() => api(`${base}/invites/${inv.id}`, { method: 'DELETE' }), 'Invite link cancelled.')
                      }
                    >
                      <IconX size={14} />
                    </ActionIcon>
                  </Group>
                ))}
              </Stack>
            )}
          </Stack>
        </Paper>
      )}

      {isOwner && (
        <Paper withBorder p="md" radius="md">
          <Stack gap="sm">
            <div>
              <Title order={4}>Add someone who has an account</Title>
              <Text size="sm" c="dimmed">
                For people who already sign in to this RailTally.
              </Text>
            </div>
            {addable.length ? (
              <Group align="flex-end">
                <Select
                  label="Person"
                  data={addable.map((a) => ({ value: a.id, label: a.displayName }))}
                  value={addId}
                  onChange={setAddId}
                  searchable
                  w={220}
                />
                <Select
                  label="Role"
                  data={ROLE_OPTIONS}
                  value={addRole}
                  allowDeselect={false}
                  onChange={(v) => setAddRole((v ?? 'editor') as Role)}
                  w={260}
                />
                <Button
                  disabled={!addId}
                  onClick={() =>
                    call(async () => {
                      await api(`${base}/people`, { method: 'POST', body: { userId: addId, role: addRole } });
                      setAddId(null);
                    }, 'Added.')
                  }
                >
                  Add
                </Button>
              </Group>
            ) : (
              <Text size="sm" c="dimmed">
                Everyone with an account is already in this collection. Use an invite link for someone new.
              </Text>
            )}
          </Stack>
        </Paper>
      )}
    </Stack>
  );
}
