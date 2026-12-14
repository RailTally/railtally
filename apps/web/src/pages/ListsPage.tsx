// Reference list manager (roadmap 1.21): makers, road names, scales, car types, tags… Edit,
// hide, merge duplicates, move to trash. Locations have their own tree screen.

import {
  ActionIcon,
  Badge,
  Button,
  Group,
  Menu,
  NavLink,
  Paper,
  ScrollArea,
  Select,
  Stack,
  Switch,
  Table,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import {
  IconDots,
  IconEye,
  IconEyeOff,
  IconGitMerge,
  IconPencil,
  IconPlus,
  IconSearch,
  IconTrash,
} from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams, useSearchParams } from 'react-router';
import { MergeModal, RETAILER_KINDS, RefEntryModal, ROAD_KINDS } from '../components/RefEntryModal.tsx';
import { tKey } from '../i18n/index.ts';
import { ApiError, api, inCollection } from '../lib/api.ts';
import { usePageTitle } from '../lib/page-title.ts';
import { type RefRow, refMatches, useReferenceList } from '../lib/queries.ts';

/** A list kind; its names read the current language (labels.json `listKind`, `listKindOne`). */
const listKind = (kind: string) => ({
  kind,
  get label() {
    return tKey(`labels:listKind.${kind}`);
  },
  get one() {
    return tKey(`labels:listKindOne.${kind}`);
  },
});
const group = (key: string, kinds: string[]) => ({
  key,
  get label() {
    return tKey(`lists:page.group.${key}`);
  },
  kinds: kinds.map(listKind),
});

export const LIST_GROUPS = [
  group('makers', ['manufacturer', 'product_line', 'scale']),
  group('railroads', ['road_name', 'paint_scheme']),
  group('equipment', [
    'car_type',
    'prototype_model',
    'coupler_type',
    'wheel_type',
    'axle_length',
    'decoder_model',
    'electronics_role',
    'track_system',
  ]),
  group('other', ['tag', 'series', 'packaging_type', 'retailer', 'expense_category']),
];

const ALL_KINDS = LIST_GROUPS.flatMap((g) => g.kinds);

const ROAD_GROUPS: Record<string, string[]> = {
  railroads: ['class1', 'regional', 'shortline'],
  leasing: ['leasing'],
  shippers: ['private_owner'],
  fictional: ['fictional', 'fantasy'],
};

export function ListsPage() {
  const { collectionId = '' } = useParams();
  const { t } = useTranslation(['lists', 'common']);
  usePageTitle(t('page.title'));
  const [params, setParams] = useSearchParams();
  const current = ALL_KINDS.find((k) => k.kind === params.get('kind')) ?? ALL_KINDS[0];
  const kind = current?.kind ?? 'manufacturer';
  const [showHidden, setShowHidden] = useState(false);
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<RefRow | 'new' | null>(null);
  const [merging, setMerging] = useState<RefRow | null>(null);
  const queryClient = useQueryClient();
  const list = useReferenceList(collectionId, kind, { hidden: showHidden });
  const makers = useReferenceList(collectionId, 'manufacturer', { hidden: true });
  // Road names: narrow by kind group (railroads, leasing companies, shippers, fictional).
  const [roadGroup, setRoadGroup] = useState<string | null>(null);
  const inGroup = (r: RefRow) =>
    kind !== 'road_name' || !roadGroup || (ROAD_GROUPS[roadGroup] ?? []).includes(r.kind as string);
  const filtered = (list.data ?? []).filter((r) => refMatches(r, q) && inGroup(r));
  // Car types: each sub-type listed under its main type (decided 2026-11-27).
  const rows =
    kind === 'car_type' && !q
      ? filtered
          .filter((r) => !r.parentId)
          .flatMap((top) => [top, ...filtered.filter((c) => c.parentId === top.id)])
          .concat(filtered.filter((c) => c.parentId && !filtered.some((t) => t.id === c.parentId)))
      : filtered;
  const [newParent, setNewParent] = useState<string | null>(null);
  const pick = (k: string) => {
    setParams({ kind: k }, { replace: true });
    setQ('');
    setRoadGroup(null);
  };

  const trash = async (r: RefRow) => {
    try {
      await api(inCollection(collectionId, `/reference/${kind}/${r.id}`), { method: 'DELETE' });
      await queryClient.invalidateQueries({ queryKey: [collectionId, 'reference', kind] });
      notifications.show({ message: t('page.trashed', { name: r.name }) });
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('page.failed') });
    }
  };

  // Hidden entries stay on existing items but are no longer offered in dropdowns.
  const toggleHidden = async (r: RefRow) => {
    try {
      await api(inCollection(collectionId, `/reference/${kind}/${r.id}`), {
        method: 'PATCH',
        body: { version: r.version, hidden: !r.hidden },
      });
      await queryClient.invalidateQueries({ queryKey: [collectionId, 'reference', kind] });
      notifications.show({
        message: r.hidden ? t('page.unhidden', { name: r.name }) : t('page.hidden', { name: r.name }),
      });
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('page.failed') });
    }
  };

  const detail = (r: RefRow) => {
    const label = (list: { value: string; label: string }[], v: unknown) =>
      list.find((o) => o.value === v)?.label ?? '';
    if (kind === 'road_name') return [r.reportingMark, label(ROAD_KINDS, r.kind)].filter(Boolean).join(' · ');
    if (kind === 'scale') return r.ratio ? t('page.scaleDetail', { ratio: r.ratio, gauge: r.gaugeMm }) : '';
    if (kind === 'product_line') return makers.data?.find((m) => m.id === r.manufacturerId)?.name ?? '';
    if (kind === 'retailer') return label(RETAILER_KINDS, r.kind);
    if (kind === 'car_type') {
      if (r.parentId) return t('page.subTypeOf', { name: list.data?.find((p) => p.id === r.parentId)?.name ?? '…' });
      const n = (list.data ?? []).filter((c) => c.parentId === r.id).length;
      return n ? t('page.subTypes', { count: n }) : '';
    }
    return '';
  };

  return (
    <Stack gap="sm">
      <Title order={2}>{t('page.title')}</Title>
      <Text c="dimmed" size="sm">
        {t('page.intro')}
      </Text>
      <Group align="flex-start" wrap="nowrap" gap="md">
        <Paper withBorder p={4} w={220} visibleFrom="sm" style={{ flexShrink: 0 }}>
          {LIST_GROUPS.map((g) => (
            <div key={g.key}>
              <Text size="xs" c="dimmed" fw={600} px="sm" pt="xs">
                {g.label}
              </Text>
              {g.kinds.map((k) => (
                <NavLink key={k.kind} label={k.label} active={k.kind === kind} onClick={() => pick(k.kind)} py={4} />
              ))}
            </div>
          ))}
        </Paper>
        <Stack gap="sm" style={{ flex: 1, minWidth: 0 }}>
          <Select
            hiddenFrom="sm"
            data={LIST_GROUPS.map((g) => ({
              group: g.label,
              items: g.kinds.map((k) => ({ value: k.kind, label: k.label })),
            }))}
            value={kind}
            onChange={(v) => v && pick(v)}
            allowDeselect={false}
            aria-label={t('page.list')}
          />
          <Group justify="space-between">
            <TextInput
              placeholder={t('page.search', { list: current?.label.toLowerCase() })}
              aria-label={t('page.search', { list: current?.label.toLowerCase() })}
              leftSection={<IconSearch size={16} />}
              value={q}
              onChange={(e) => setQ(e.currentTarget.value)}
              style={{ flex: 1, maxWidth: 360 }}
            />
            {kind === 'road_name' && (
              <Select
                aria-label={t('page.kind')}
                placeholder={t('page.allKinds')}
                data={[
                  { value: 'railroads', label: t('page.roadGroup.railroads') },
                  { value: 'leasing', label: t('page.roadGroup.leasing') },
                  { value: 'shippers', label: t('page.roadGroup.shippers') },
                  { value: 'fictional', label: t('page.roadGroup.fictional') },
                ]}
                value={roadGroup}
                onChange={setRoadGroup}
                clearable
                w={210}
              />
            )}
            <Group gap="sm">
              <Button
                variant="default"
                size="xs"
                component="a"
                href={`/api/collections/${collectionId}/export/reference/${kind}.csv`}
                download
              >
                {t('page.exportCsv')}
              </Button>
              <Switch
                label={t('page.showHidden')}
                checked={showHidden}
                onChange={(e) => setShowHidden(e.currentTarget.checked)}
              />
              <Button leftSection={<IconPlus size={16} />} onClick={() => setEditing('new')}>
                {t('page.add')}
              </Button>
            </Group>
          </Group>
          <ScrollArea type="auto">
            <Table miw={480}>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>{t('page.name')}</Table.Th>
                  <Table.Th>{t('page.details')}</Table.Th>
                  <Table.Th>{t('page.otherNames')}</Table.Th>
                  <Table.Th w={40} />
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {rows.map((r) => (
                  <Table.Tr key={r.id}>
                    <Table.Td>
                      <Text
                        size="sm"
                        fw={kind === 'car_type' && r.parentId && !q ? 400 : 500}
                        c={r.hidden ? 'dimmed' : undefined}
                        pl={kind === 'car_type' && r.parentId && !q ? 'lg' : 0}
                      >
                        {kind === 'car_type' && r.parentId && !q ? `↳ ${r.name}` : r.name}
                      </Text>
                      {r.hidden && (
                        <Badge size="xs" variant="light" color="gray">
                          {t('page.hiddenBadge')}
                        </Badge>
                      )}
                    </Table.Td>
                    <Table.Td>
                      <Text size="sm" c="dimmed">
                        {detail(r)}
                      </Text>
                    </Table.Td>
                    <Table.Td>
                      <Text size="xs" c="dimmed" lineClamp={1}>
                        {r.aliases.join(', ')}
                      </Text>
                    </Table.Td>
                    <Table.Td>
                      <Menu position="bottom-end">
                        <Menu.Target>
                          <ActionIcon variant="subtle" color="gray" aria-label={t('page.actionsFor', { name: r.name })}>
                            <IconDots size={16} />
                          </ActionIcon>
                        </Menu.Target>
                        <Menu.Dropdown>
                          {kind === 'car_type' && !r.parentId && (
                            <Menu.Item
                              leftSection={<IconPlus size={14} />}
                              onClick={() => {
                                setNewParent(r.id);
                                setEditing('new');
                              }}
                            >
                              {t('page.addSubType')}
                            </Menu.Item>
                          )}
                          <Menu.Item leftSection={<IconPencil size={14} />} onClick={() => setEditing(r)}>
                            {t('page.edit')}
                          </Menu.Item>
                          <Menu.Item
                            leftSection={r.hidden ? <IconEye size={14} /> : <IconEyeOff size={14} />}
                            onClick={() => toggleHidden(r)}
                          >
                            {r.hidden ? t('page.unhide') : t('page.hide')}
                          </Menu.Item>
                          <Menu.Item leftSection={<IconGitMerge size={14} />} onClick={() => setMerging(r)}>
                            {t('page.mergeInto')}
                          </Menu.Item>
                          <Menu.Item color="red" leftSection={<IconTrash size={14} />} onClick={() => trash(r)}>
                            {t('page.trash')}
                          </Menu.Item>
                        </Menu.Dropdown>
                      </Menu>
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </ScrollArea>
          <Text size="sm" c="dimmed">
            {list.data ? t('page.count', { count: rows.length }) : t('common:loading')}
          </Text>
        </Stack>
      </Group>
      {editing && (
        <RefEntryModal
          collectionId={collectionId}
          kind={kind}
          kindLabel={current?.one ?? t('page.entry')}
          entry={editing === 'new' ? null : editing}
          initial={editing === 'new' && newParent ? { parentId: newParent } : undefined}
          onClose={() => {
            setEditing(null);
            setNewParent(null);
          }}
        />
      )}
      {merging && (
        <MergeModal collectionId={collectionId} kind={kind} entry={merging} onClose={() => setMerging(null)} />
      )}
    </Stack>
  );
}
