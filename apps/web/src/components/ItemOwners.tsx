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
import { ApiError, api, inCollection } from '../lib/api.ts';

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
  const queryClient = useQueryClient();
  const owners = useItemOwners(collectionId);
  const [search, setSearch] = useState('');
  const typed = search.trim();
  const data = (owners.data ?? []).map((o) => ({ value: o.id, label: o.name }));
  if (typed && !(owners.data ?? []).some((o) => o.name.toLowerCase() === typed.toLowerCase())) {
    data.push({ value: `${ADD}${typed}`, label: `Add "${typed}"` });
  }
  return (
    <Select
      label="Owner"
      placeholder="The collection"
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
          notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : 'Could not add it.' });
        }
      }}
      {...rest}
    />
  );
}

/** Settings → People: the owners list (rename, remove; removing gives their items back). */
export function ItemOwnersSection({ collectionId, canEdit }: { collectionId: string; canEdit: boolean }) {
  const queryClient = useQueryClient();
  const owners = useItemOwners(collectionId);
  const [name, setName] = useState('');
  const [editing, setEditing] = useState<{ id: string; name: string; version: number } | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: [collectionId] });
  const call = async (fn: () => Promise<unknown>, done?: string) => {
    try {
      await fn();
      await refresh();
      if (done) notifications.show({ message: done });
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : 'Could not do that.' });
    }
  };
  const list = owners.data ?? [];
  return (
    <Paper withBorder p="md" radius="md">
      <Stack gap="sm">
        <div>
          <Title order={4}>Item owners</Title>
          <Text size="sm" c="dimmed">
            Who owns each item, for a club where members bring their own equipment. They don't need to sign in. Items
            with no owner belong to the collection.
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
                              'Renamed.',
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
                      {o.itemCount} item{o.itemCount === 1 ? '' : 's'}
                    </Text>
                  </Table.Td>
                  <Table.Td w={80}>
                    {canEdit && (
                      <Group gap={4} wrap="nowrap" justify="flex-end">
                        <ActionIcon
                          variant="subtle"
                          color="gray"
                          aria-label={`Rename ${o.name}`}
                          onClick={() => setEditing({ id: o.id, name: o.name, version: o.version })}
                        >
                          <IconPencil size={14} />
                        </ActionIcon>
                        <ActionIcon
                          variant="subtle"
                          color="red"
                          aria-label={`Remove ${o.name}`}
                          onClick={() =>
                            call(async () => {
                              const r = await api<{ itemsReturned: number }>(
                                inCollection(collectionId, `/owners/${o.id}`),
                                { method: 'DELETE' },
                              );
                              notifications.show({
                                message: `${o.name} removed${r.itemsReturned ? `; ${r.itemsReturned} item${r.itemsReturned === 1 ? '' : 's'} now belong to the collection` : ''}.`,
                              });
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
              label="Add an owner"
              placeholder="Sam Rivera"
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
                }, 'Owner added.')
              }
            >
              Add
            </Button>
          </Group>
        )}
      </Stack>
    </Paper>
  );
}
