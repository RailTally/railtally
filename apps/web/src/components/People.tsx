// Settings → People (decided 2026-11-28): who's in this collection and what they can do.
// Owners change roles, remove people and make invite links (editor or viewer; one use; 7 days).
// Owners who are also administrators can add someone who already has an account: only
// administrators see the account list (decided 2026-11-30). Anyone can leave, except the last owner.

import { ActionIcon, Badge, Button, CopyButton, Group, Paper, Select, Stack, Table, Text, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconCheck, IconCopy, IconX } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, api } from '../lib/api.ts';
import { useAuthStatus } from '../lib/auth.ts';
import { ROLE_LABELS } from '../lib/labels.ts';
import { ConfirmModal } from './ConfirmModal.tsx';

type Role = 'owner' | 'editor' | 'viewer';

interface PeopleData {
  you: { userId: string; role: Role };
  members: { userId: string; displayName: string; email: string | null; role: Role; signIn: string[] }[];
  invites: { id: string; role: 'editor' | 'viewer'; createdAt: number; expiresAt: number; createdBy: string }[];
}

const NOW_KEY = { owner: 'people.nowOwner', editor: 'people.nowEditor', viewer: 'people.nowViewer' } as const;

export function People({ collectionId }: { collectionId: string }) {
  const { t } = useTranslation('settings');
  const ROLE_OPTIONS = [
    { value: 'owner', label: t('people.roleOwner') },
    { value: 'editor', label: t('people.roleEditor') },
    { value: 'viewer', label: t('people.roleViewer') },
  ];
  const queryClient = useQueryClient();
  const key = ['people', collectionId];
  const people = useQuery({
    queryKey: key,
    queryFn: () => api<PeopleData>(`/api/collections/${collectionId}/people`),
  });
  const isOwner = people.data?.you.role === 'owner';
  const isAdmin = Boolean(useAuthStatus().data?.user?.isInstanceAdmin);
  const accounts = useQuery({
    queryKey: ['accounts'],
    queryFn: async () => (await api<{ accounts: { id: string; displayName: string }[] }>('/api/accounts')).accounts,
    enabled: isOwner && isAdmin,
  });
  const [inviteRole, setInviteRole] = useState<'editor' | 'viewer'>('editor');
  const [newLink, setNewLink] = useState<string | null>(null);
  const [addId, setAddId] = useState<string | null>(null);
  const [addRole, setAddRole] = useState<Role>('editor');
  const [confirming, setConfirming] = useState<{
    title: string;
    body: string;
    label: string;
    run: () => unknown;
  } | null>(null);

  const call = async (fn: () => Promise<unknown>, done?: string) => {
    try {
      await fn();
      await queryClient.invalidateQueries({ queryKey: key });
      if (done) notifications.show({ message: done });
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('people.failed') });
    }
  };
  const base = `/api/collections/${collectionId}`;

  if (!people.data) return null;
  const { you, members, invites } = people.data;
  const memberIds = new Set(members.map((m) => m.userId));
  const addable = (accounts.data ?? []).filter((a) => !memberIds.has(a.id));

  return (
    <Stack gap="md">
      <ConfirmModal
        opened={!!confirming}
        title={confirming?.title ?? ''}
        body={confirming?.body ?? ''}
        confirmLabel={confirming?.label ?? ''}
        onConfirm={() => confirming?.run()}
        onClose={() => setConfirming(null)}
      />
      <Paper withBorder p="md" radius="md">
        <Stack gap="sm">
          <Title order={4}>{t('people.title')}</Title>
          <Table>
            <Table.Tbody>
              {members.map((m) => (
                <Table.Tr key={m.userId}>
                  <Table.Td>
                    <Text size="sm">
                      {m.displayName}
                      {m.userId === you.userId && (
                        <Badge size="xs" variant="light" ml={6}>
                          {t('people.you')}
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
                        aria-label={t('people.roleFor', { name: m.displayName })}
                        data={ROLE_OPTIONS}
                        value={m.role}
                        allowDeselect={false}
                        onChange={(v) =>
                          v &&
                          v !== m.role &&
                          call(
                            () => api(`${base}/people/${m.userId}`, { method: 'PATCH', body: { role: v } }),
                            t(NOW_KEY[v as Role], { name: m.displayName }),
                          )
                        }
                      />
                    ) : (
                      <Text size="sm">{ROLE_LABELS[m.role]}</Text>
                    )}
                  </Table.Td>
                  <Table.Td w={110} ta="right">
                    {m.userId === you.userId ? (
                      <Button
                        size="compact-xs"
                        variant="subtle"
                        color="red"
                        onClick={() =>
                          setConfirming({
                            title: t('people.leaveTitle'),
                            body: t('people.leaveBody'),
                            label: t('people.leave'),
                            run: () =>
                              call(async () => {
                                await api(`${base}/people/${m.userId}`, { method: 'DELETE' });
                                window.location.assign('/');
                              }),
                          })
                        }
                      >
                        {t('people.leave')}
                      </Button>
                    ) : (
                      isOwner && (
                        <Button
                          size="compact-xs"
                          variant="subtle"
                          color="red"
                          onClick={() =>
                            setConfirming({
                              title: t('people.removeTitle', { name: m.displayName }),
                              body: t('people.removeBody', { name: m.displayName }),
                              label: t('people.remove'),
                              run: () =>
                                call(
                                  () => api(`${base}/people/${m.userId}`, { method: 'DELETE' }),
                                  t('people.removed', { name: m.displayName }),
                                ),
                            })
                          }
                        >
                          {t('people.remove')}
                        </Button>
                      )
                    )}
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
          <Text size="xs" c="dimmed">
            {t('people.ownerNote')}
          </Text>
        </Stack>
      </Paper>

      {isOwner && (
        <Paper withBorder p="md" radius="md">
          <Stack gap="sm">
            <div>
              <Title order={4}>{t('people.inviteTitle')}</Title>
              <Text size="sm" c="dimmed">
                {t('people.inviteHint')}
              </Text>
            </div>
            <Group align="flex-end">
              <Select
                label={t('people.theyCan')}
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
                {t('people.makeLink')}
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
                        {copied ? t('people.copied') : t('people.copy')}
                      </Button>
                    )}
                  </CopyButton>
                </Group>
                <Text size="xs" c="dimmed" mt={4}>
                  {t('people.copyNow')}
                </Text>
              </Paper>
            )}
            {invites.length > 0 && (
              <Stack gap={4}>
                <Text size="sm" fw={500}>
                  {t('people.unused')}
                </Text>
                {invites.map((inv) => (
                  <Group key={inv.id} justify="space-between" wrap="nowrap">
                    <Text size="sm">
                      {t('people.inviteRow', {
                        role: ROLE_LABELS[inv.role],
                        by: inv.createdBy,
                        date: new Date(inv.expiresAt).toLocaleDateString(),
                      })}
                    </Text>
                    <ActionIcon
                      variant="subtle"
                      color="gray"
                      aria-label={t('people.cancelLink')}
                      onClick={() =>
                        call(() => api(`${base}/invites/${inv.id}`, { method: 'DELETE' }), t('people.linkCancelled'))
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

      {isOwner && isAdmin && (
        <Paper withBorder p="md" radius="md">
          <Stack gap="sm">
            <div>
              <Title order={4}>{t('people.addTitle')}</Title>
              <Text size="sm" c="dimmed">
                {t('people.addHint')}
              </Text>
            </div>
            {addable.length ? (
              <Group align="flex-end">
                <Select
                  label={t('people.person')}
                  data={addable.map((a) => ({ value: a.id, label: a.displayName }))}
                  value={addId}
                  onChange={setAddId}
                  searchable
                  w={220}
                />
                <Select
                  label={t('people.role')}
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
                    }, t('people.added'))
                  }
                >
                  {t('people.add')}
                </Button>
              </Group>
            ) : (
              <Text size="sm" c="dimmed">
                {t('people.everyone')}
              </Text>
            )}
          </Stack>
        </Paper>
      )}
    </Stack>
  );
}
