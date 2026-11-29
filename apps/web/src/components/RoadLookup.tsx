// "Look up online" inside the road name editor: search Wikidata (through the server) and
// use a result to fill in the official name, reporting mark, years and mergers. Shown only
// when the administrator has turned online lookups on. A railroad that is already in your
// list is offered as a merge instead, so the lookup never makes a duplicate.

import { Anchor, Badge, Button, Group, Paper, Stack, Text, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconWorldSearch } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import i18n from '../i18n/index.ts';
import { ApiError, api, inCollection } from '../lib/api.ts';
import type { RefRow } from '../lib/queries.ts';

interface Candidate {
  qid: string;
  name: string;
  description: string | null;
  marks: string[];
  country: string | null;
  fromYear: number | null;
  toYear: number | null;
  successors: { qid: string; name: string }[];
  inYourList: { id: string; name: string } | null;
}

const years = (c: Candidate) =>
  c.fromYear || c.toYear
    ? `${c.fromYear ?? '?'}–${c.toYear ?? (c.fromYear ? i18n.t('lists:lookup.today') : '?')}`
    : null;

export function RoadLookup({
  collectionId,
  entry,
  onApplied,
  onMerge,
}: {
  collectionId: string;
  entry: RefRow;
  /** Called after a result was used (the entry changed; the editor should close). */
  onApplied: () => void;
  /** Called with the existing entry's id when the result is already in your list. */
  onMerge: (intoId: string) => void;
}) {
  const { t } = useTranslation('lists');
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState(entry.name);
  const [results, setResults] = useState<Candidate[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const search = async () => {
    setBusy('search');
    try {
      const res = await api<{ items: Candidate[] }>(
        inCollection(collectionId, `/road-lookup?q=${encodeURIComponent(q.trim())}`),
      );
      setResults(res.items);
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('lookup.failed') });
    } finally {
      setBusy(null);
    }
  };

  const use = async (c: Candidate) => {
    setBusy(c.qid);
    try {
      const res = await api<{ road: RefRow; linked: string[]; notInList: string[] }>(
        inCollection(collectionId, `/reference/road_name/${entry.id}/lookup`),
        { method: 'POST', body: { qid: c.qid, version: entry.version } },
      );
      await queryClient.invalidateQueries({ queryKey: [collectionId] });
      const extra = [
        res.linked.length ? t('lookup.linked', { names: res.linked.join(', ') }) : '',
        res.notInList.length ? t('lookup.notInList', { names: res.notInList.join(', ') }) : '',
      ]
        .filter(Boolean)
        .join(' ');
      notifications.show({
        message: res.road.reportingMark
          ? t('lookup.updatedMark', { name: res.road.name, mark: res.road.reportingMark, extra })
          : t('lookup.updated', { name: res.road.name, extra }),
      });
      onApplied();
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('lookup.useFailed') });
    } finally {
      setBusy(null);
    }
  };

  if (!open) {
    return (
      <Button variant="light" leftSection={<IconWorldSearch size={16} />} onClick={() => setOpen(true)}>
        {t('lookup.open')}
      </Button>
    );
  }

  return (
    <Paper withBorder p="sm" radius="md">
      <Stack gap="xs">
        <Text size="sm" fw={600}>
          {t('lookup.title')}
        </Text>
        <Group gap="xs" align="flex-end" wrap="nowrap">
          <TextInput
            style={{ flex: 1 }}
            aria-label={t('lookup.queryLabel')}
            placeholder={t('lookup.queryPlaceholder')}
            value={q}
            onChange={(e) => setQ(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void search();
              }
            }}
          />
          <Button onClick={search} loading={busy === 'search'} disabled={q.trim().length < 2}>
            {t('lookup.search')}
          </Button>
        </Group>
        <Text size="xs" c="dimmed">
          <Trans
            t={t}
            i18nKey="lookup.source"
            components={{ link: <Anchor href="https://www.wikidata.org" target="_blank" rel="noreferrer" size="xs" /> }}
          />
        </Text>
        {results?.length === 0 && <Text size="sm">{t('lookup.nothing')}</Text>}
        {results?.map((c) => (
          <Paper key={c.qid} withBorder p="xs" radius="sm">
            <Group justify="space-between" wrap="nowrap" align="flex-start">
              <Stack gap={2}>
                <Group gap={6}>
                  <Text size="sm" fw={600}>
                    {c.name}
                  </Text>
                  {c.marks[0] && (
                    <Badge size="sm" variant="light">
                      {c.marks.join(' / ')}
                    </Badge>
                  )}
                </Group>
                <Text size="xs" c="dimmed">
                  {[c.country, years(c), c.description].filter(Boolean).join(' · ')}
                </Text>
                <Anchor href={`https://www.wikidata.org/wiki/${c.qid}`} target="_blank" rel="noreferrer" size="xs">
                  {t('lookup.view', { qid: c.qid })}
                </Anchor>
                {c.successors.length > 0 && (
                  <Text size="xs">{t('lookup.mergedInto', { names: c.successors.map((s) => s.name).join(', ') })}</Text>
                )}
                {c.inYourList && c.inYourList.id !== entry.id && (
                  <Text size="xs" c="brass.8">
                    {t('lookup.already', { name: c.inYourList.name })}
                  </Text>
                )}
              </Stack>
              {c.inYourList && c.inYourList.id !== entry.id ? (
                <Button size="xs" variant="light" color="brass" onClick={() => onMerge(c.inYourList?.id ?? '')}>
                  {t('lookup.merge')}
                </Button>
              ) : (
                <Button size="xs" onClick={() => use(c)} loading={busy === c.qid} disabled={busy !== null}>
                  {t('lookup.use')}
                </Button>
              )}
            </Group>
          </Paper>
        ))}
        {results && results.length > 0 && (
          <Text size="xs" c="dimmed">
            {t('lookup.useNote', { name: entry.name })}
          </Text>
        )}
      </Stack>
    </Paper>
  );
}
