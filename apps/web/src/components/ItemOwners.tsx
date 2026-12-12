// Item owners (decided 2026-11-28): who owns each item in a club collection, including members
// without a login. An Owner dropdown that can add a name by typing it, and the list of owners
// for Settings → People. No owner on an item means the collection owns it.

import {
  ActionIcon,
  Button,
  Group,
  Paper,
  Select,
  type SelectProps,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconPencil, IconTrash } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, api, inCollection } from '../lib/api.ts';
import { ConfirmModal } from './ConfirmModal.tsx';

export interface ItemOwner {
  id: string;
  name: string;
  userId: string | null;
  contactNote: string | null;
  itemCount: number;
  version: number;
}

const ADD = '__add__:';

export function useItemOwners(collectionId: string) {
  return useQuery({
    queryKey: [collectionId, 'owners'],
    queryFn: async () => (await api<{ owners: ItemOwner[] }>(inCollection(collectionId, '/owners'))).owners,
    staleTime: 60_000,
  });
}

/** The Owner field: pick an owner, leave empty for the collection, or type a new name. */
export function OwnerSelect({
  collectionId,
  value,
  onChange,
  ...rest
}: Omit<SelectProps, 'data' | 'value' | 'onChange'> & {
  collectionId: string;
  value: string | null;
  onChange: (id: string | null) => void;
}) {
  const { t } = useTranslation(['settings', 'common']);
  const queryClient = useQueryClient();
  const owners = useItemOwners(collectionId);
  const [search, setSearch] = useState('');
  const typed = search.trim();
  const data = (owners.data ?? []).map((o) => ({ value: o.id, label: o.name }));
  if (typed && !(owners.data ?? []).some((o) => o.name.toLowerCase() === typed.toLowerCase())) {
    data.push({ value: `${ADD}${typed}`, label: t('common:addTyped', { text: typed }) });
  }
  return (
    <Select
      label={t('owners.owner')}
      placeholder={t('owners.theCollection')}
      searchable
      clearable
      data={data}
      value={value}
      searchValue={search}
      onSearchChange={setSearch}
      filter={({ options, search: text }) =>
        options.filter(
          (o) =>
            !('value' in o) || o.value.startsWith(ADD) || o.label.toLowerCase().includes(text.trim().toLowerCase()),
        )
      }
      onChange={async (v) => {
        if (!v?.startsWith(ADD)) {
          onChange(v);
          return;
        }
        try {
          const created = await api<ItemOwner>(inCollection(collectionId, '/owners'), {
            method: 'POST',
            body: { name: v.slice(ADD.length) },
          });
          await queryClient.invalidateQueries({ queryKey: [collectionId, 'owners'] });
          onChange(created.id);
          setSearch('');
        } catch (err) {
          notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('common:addFailed') });
        }
      }}
      {...rest}
    />
  );
}

/** Settings → People: the owners list (rename, remove; removing gives their items back). */
export function ItemOwnersSection({ collectionId, canEdit }: { collectionId: string; canEdit: boolean }) {
  const { t } = useTranslation(['settings', 'common']);
  const queryClient = useQueryClient();
  const owners = useItemOwners(collectionId);
  const [name, setName] = useState('');
  const [editing, setEditing] = useState<{ id: string; name: string; version: number } | null>(null);
  const [confirming, setConfirming] = useState<{
    title: string;
    body: string;
    label: string;
    run: () => unknown;
  } | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: [collectionId] });
  const call = async (fn: () => Promise<unknown>, done?: string) => {
    try {
      await fn();
      await refresh();
      if (done) notifications.show({ message: done });
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('common:failed') });
    }
  };
  const list = owners.data ?? [];
  return (
    <Paper withBorder p="md" radius="md">
      <ConfirmModal
        opened={!!confirming}
        title={confirming?.title ?? ''}
        body={confirming?.body ?? ''}
        confirmLabel={confirming?.label ?? ''}
        onConfirm={() => confirming?.run()}
        onClose={() => setConfirming(null)}
      />
      <Stack gap="sm">
        <div>
          <Title order={4}>{t('owners.title')}</Title>
          <Text size="sm" c="dimmed">
            {t('owners.hint')}
          </Text>
        </div>
        {list.length > 0 && (
          <Table>
            <Table.Tbody>
              {list.map((o) => (
                <Table.Tr key={o.id}>
                  <Table.Td>
                    {editing?.id === o.id ? (
                      <TextInput
                        size="xs"
                        aria-label={t('owners.newName', { name: o.name })}
                        value={editing.name}
                        onChange={(e) => setEditing({ ...editing, name: e.currentTarget.value })}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            void call(
                              () =>
                                api(inCollection(collectionId, `/owners/${o.id}`), {
                                  method: 'PATCH',
                                  body: { version: editing.version, name: editing.name },
                                }),
                              t('owners.renamed'),
                            ).then(() => setEditing(null));
                          }
                          if (e.key === 'Escape') setEditing(null);
                        }}
                        autoFocus
                      />
                    ) : (
                      <Text size="sm">{o.name}</Text>
                    )}
                  </Table.Td>
                  <Table.Td w={120}>
                    <Text size="sm" c="dimmed">
                      {t('owners.items', { count: o.itemCount })}
                    </Text>
                  </Table.Td>
                  <Table.Td w={80}>
                    {canEdit && (
                      <Group gap={4} wrap="nowrap" justify="flex-end">
                        <ActionIcon
                          variant="subtle"
                          color="gray"
                          aria-label={t('owners.rename', { name: o.name })}
                          onClick={() => setEditing({ id: o.id, name: o.name, version: o.version })}
                        >
                          <IconPencil size={14} />
                        </ActionIcon>
                        <ActionIcon
                          variant="subtle"
                          color="red"
                          aria-label={t('owners.remove', { name: o.name })}
                          onClick={() =>
                            setConfirming({
                              title: t('owners.removeTitle', { name: o.name }),
                              body: t('owners.removeBody', { name: o.name, count: o.itemCount }),
                              label: t('common:remove'),
                              run: () =>
                                call(async () => {
                                  const r = await api<{ itemsReturned: number }>(
                                    inCollection(collectionId, `/owners/${o.id}`),
                                    { method: 'DELETE' },
                                  );
                                  notifications.show({
                                    message: r.itemsReturned
                                      ? t('owners.removedReturned', { name: o.name, count: r.itemsReturned })
                                      : t('owners.removed', { name: o.name }),
                                  });
                                }),
                            })
                          }
                        >
                          <IconTrash size={14} />
                        </ActionIcon>
                      </Group>
                    )}
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        )}
        {canEdit && (
          <Group align="flex-end">
            <TextInput
              label={t('owners.add')}
              placeholder={t('owners.addPlaceholder')}
              value={name}
              onChange={(e) => setName(e.currentTarget.value)}
              w={260}
            />
            <Button
              variant="light"
              disabled={!name.trim()}
              onClick={() =>
                call(async () => {
                  await api(inCollection(collectionId, '/owners'), { method: 'POST', body: { name: name.trim() } });
                  setName('');
                }, t('owners.added'))
              }
            >
              {t('owners.addButton')}
            </Button>
          </Group>
        )}
      </Stack>
    </Paper>
  );
}
