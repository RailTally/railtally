// Locations tree (roadmap 1.22): rooms → shelves → boxes. Add children, rename, move, merge
// and trash. Core refuses loops (a box inside itself) and duplicate names under one parent.

import { ActionIcon, Badge, Button, Group, Menu, Paper, Stack, Text, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconDots, IconGitMerge, IconPencil, IconPlus, IconTrash } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { MergeModal, RefEntryModal } from '../components/RefEntryModal.tsx';
import { labelMap } from '../i18n/index.ts';
import { ApiError, api, inCollection } from '../lib/api.ts';
import { usePageTitle } from '../lib/page-title.ts';
import { type RefRow, useReferenceList } from '../lib/queries.ts';

const KIND_LABEL = labelMap('labels:locationKindShort', [
  'room',
  'storage',
  'container',
  'slot',
  'layout',
  'club',
]) as Record<string, string>;

/** Children by parent id ('' = top level). Orphans (parent hidden or gone) show at the top. */
export function buildTree(rows: { id: string; parentId?: unknown }[]): Map<string, string[]> {
  const ids = new Set(rows.map((r) => r.id));
  const tree = new Map<string, string[]>();
  for (const r of rows) {
    const parent = typeof r.parentId === 'string' && ids.has(r.parentId) ? r.parentId : '';
    tree.set(parent, [...(tree.get(parent) ?? []), r.id]);
  }
  return tree;
}

export function LocationsPage() {
  const { collectionId = '' } = useParams();
  const { t } = useTranslation('lists');
  usePageTitle(t('locations.title'));
  const queryClient = useQueryClient();
  const list = useReferenceList(collectionId, 'location', { hidden: true });
  const [editing, setEditing] = useState<{ entry: RefRow | null; parentId?: string } | null>(null);
  const [merging, setMerging] = useState<RefRow | null>(null);
  const rows = list.data ?? [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const tree = buildTree(rows);

  const trash = async (r: RefRow) => {
    if ((tree.get(r.id) ?? []).length > 0) {
      notifications.show({ color: 'red', message: t('locations.notEmpty') });
      return;
    }
    try {
      await api(inCollection(collectionId, `/reference/location/${r.id}`), { method: 'DELETE' });
      await queryClient.invalidateQueries({ queryKey: [collectionId, 'reference', 'location'] });
      notifications.show({ message: t('locations.trashed', { name: r.name }) });
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('locations.failed') });
    }
  };

  const renderNode = (id: string, depth: number) => {
    const r = byId.get(id);
    if (!r) return null;
    const children = tree.get(id) ?? [];
    return (
      <div key={id}>
        <Group
          justify="space-between"
          wrap="nowrap"
          py={6}
          pl={depth * 24}
          style={{ borderBottom: '1px solid var(--mantine-color-default-border)' }}
        >
          <Group gap="xs" wrap="nowrap">
            <Text size="sm" fw={depth === 0 ? 600 : 400} c={r.hidden ? 'dimmed' : undefined}>
              {r.name}
            </Text>
            <Badge size="xs" variant="light" color="gray">
              {KIND_LABEL[String(r.kind)] ?? String(r.kind)}
            </Badge>
          </Group>
          <Group gap={4} wrap="nowrap">
            <Button
              size="compact-xs"
              variant="subtle"
              leftSection={<IconPlus size={12} />}
              onClick={() => setEditing({ entry: null, parentId: id })}
            >
              {t('locations.inside')}
            </Button>
            <Menu position="bottom-end">
              <Menu.Target>
                <ActionIcon variant="subtle" color="gray" aria-label={t('locations.actionsFor', { name: r.name })}>
                  <IconDots size={16} />
                </ActionIcon>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Item leftSection={<IconPencil size={14} />} onClick={() => setEditing({ entry: r })}>
                  {t('locations.edit')}
                </Menu.Item>
                <Menu.Item leftSection={<IconGitMerge size={14} />} onClick={() => setMerging(r)}>
                  {t('locations.merge')}
                </Menu.Item>
                <Menu.Item color="red" leftSection={<IconTrash size={14} />} onClick={() => trash(r)}>
                  {t('locations.trash')}
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>
          </Group>
        </Group>
        {children
          .map((c) => byId.get(c))
          .filter((c): c is RefRow => Boolean(c))
          .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
          .map((c) => renderNode(c.id, depth + 1))}
      </div>
    );
  };

  const top = (tree.get('') ?? []).map((id) => byId.get(id)).filter((r): r is RefRow => Boolean(r));
  return (
    <Stack gap="sm" maw={760}>
      <Group justify="space-between">
        <Title order={2}>{t('locations.title')}</Title>
        <Button leftSection={<IconPlus size={16} />} onClick={() => setEditing({ entry: null })}>
          {t('locations.add')}
        </Button>
      </Group>
      <Text c="dimmed" size="sm">
        {t('locations.intro')}
      </Text>
      {list.data && rows.length === 0 && (
        <Text size="sm" c="dimmed" py="lg" ta="center">
          {t('locations.none')}
        </Text>
      )}
      {rows.length > 0 && (
        <Paper withBorder px="sm">
          {top
            .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
            .map((r) => renderNode(r.id, 0))}
        </Paper>
      )}
      {editing && (
        <RefEntryModal
          collectionId={collectionId}
          kind="location"
          kindLabel={t('locations.location')}
          entry={editing.entry}
          initial={editing.parentId ? { parentId: editing.parentId, kind: 'storage' } : { kind: 'room' }}
          onClose={() => setEditing(null)}
        />
      )}
      {merging && (
        <MergeModal collectionId={collectionId} kind="location" entry={merging} onClose={() => setMerging(null)} />
      )}
    </Stack>
  );
}
