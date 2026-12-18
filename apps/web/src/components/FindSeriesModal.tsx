// Find a series in the community catalog (SR6c, docs/community-catalog.md §6.7): Copy it into the
// collection, or (from a series' own page) Link that series to the catalog's copy. Only what is
// typed is sent; nothing is asked in the background.

import { Alert, Anchor, Badge, Button, Group, Modal, Paper, Stack, Text, TextInput } from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { ApiError, api, inCollection } from '../lib/api.ts';
import { useReferenceList } from '../lib/queries.ts';
import type { SeriesCatalogView } from './SeriesCatalogCard.tsx';

interface Found {
  series: {
    id: string;
    name: string;
    manufacturerKey: string;
    description: string | null;
    licence: string;
    credits: string[];
    places: number;
    specials: number;
  };
  here: { copiedAs: string | null; sameNameAs: string | null; carsHere: number };
}

export function FindSeriesModal({
  collectionId,
  link,
  onClose,
}: {
  collectionId: string;
  /** From a series' page: Link that series instead of Copy. */
  link?: { seriesId: string; name: string; onLinked: (card: SeriesCatalogView) => void };
  onClose: () => void;
}) {
  const { t } = useTranslation('series');
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const makers = useReferenceList(collectionId, 'manufacturer', { hidden: true });
  const makerName = (key: string) => makers.data?.find((m) => m.globalKey === key)?.name ?? key;
  const [q, setQ] = useState(link?.name ?? '');
  const [debounced] = useDebouncedValue(q.trim(), 400);
  const [busy, setBusy] = useState<string | null>(null);
  const uid = useId();
  const found = useQuery({
    queryKey: [collectionId, 'series-catalog', debounced],
    queryFn: () =>
      api<{ results: Found[] }>(inCollection(collectionId, `/series-catalog?q=${encodeURIComponent(debounced)}`)),
    enabled: debounced.length >= 2,
    retry: false,
    gcTime: 0,
  });

  const act = async (id: string) => {
    setBusy(id);
    try {
      if (link) {
        const card = await api<SeriesCatalogView>(inCollection(collectionId, `/series/${link.seriesId}/catalog/link`), {
          method: 'POST',
          body: { catalogId: id },
        });
        await queryClient.invalidateQueries({ queryKey: [collectionId, 'series'] });
        link.onLinked(card);
      } else {
        const { seriesId } = await api<{ seriesId: string }>(
          inCollection(collectionId, `/series-catalog/${encodeURIComponent(id)}/copy`),
          { method: 'POST', body: {} },
        );
        await queryClient.invalidateQueries({ queryKey: [collectionId, 'series'] });
        await queryClient.invalidateQueries({ queryKey: [collectionId, 'reference', 'series'] });
        notifications.show({ color: 'green', message: t('find.copied') });
        navigate(`/c/${collectionId}/series/${seriesId}`);
      }
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('catalog.failed') });
    } finally {
      setBusy(null);
    }
  };

  const results = found.data?.results ?? [];
  return (
    <Modal opened onClose={onClose} title={link ? t('find.linkTitle') : t('find.title')} size="lg">
      <Stack gap="sm">
        <Text size="sm">{link ? t('find.linkIntro') : t('find.intro')}</Text>
        <TextInput
          label={t('find.search')}
          value={q}
          onChange={(e) => setQ(e.currentTarget.value)}
          data-autofocus
          maxLength={200}
        />
        {found.isError && <Alert color="red">{found.error.message}</Alert>}
        {found.data && results.length === 0 && (
          <Text size="sm" c="dimmed">
            {t('find.none')}
          </Text>
        )}
        {results.map(({ series: s, here }) => (
          <Paper key={s.id} withBorder p="sm">
            {/* Same layout as the catalog search card: the details keep at least 12rem and wrap long
                unbroken words; on a narrow phone the button or badge drops below them. */}
            <Group justify="space-between" wrap="wrap" align="flex-start">
              <Stack gap={2} style={{ flex: '1 1 12rem', minWidth: 0, overflowWrap: 'anywhere' }}>
                <Text fw={600} id={`${uid}-${s.id}`}>
                  {s.name}
                </Text>
                <Text size="xs" c="dimmed">
                  {makerName(s.manufacturerKey)}
                </Text>
                <Text size="sm">
                  {t('find.places', { count: s.places })}
                  {s.specials > 0 && ` · ${t('find.specials', { count: s.specials })}`}
                  {' · '}
                  {t('find.carsHere', { count: here.carsHere })}
                </Text>
                {s.credits.length > 0 && (
                  <Text size="xs" c="dimmed">
                    {t('catalog.credit', { credit: s.credits.join('; ') })}
                  </Text>
                )}
                {!link && here.sameNameAs && !here.copiedAs && (
                  <Text size="sm">
                    {t('find.sameName')}{' '}
                    <Anchor
                      component={Link}
                      to={`/c/${collectionId}/series/${here.sameNameAs}`}
                      aria-describedby={`${uid}-${s.id}`}
                      onClick={onClose}
                    >
                      {t('find.openYours')}
                    </Anchor>
                  </Text>
                )}
              </Stack>
              {here.copiedAs ? (
                <Stack gap={4} align="flex-start" style={{ flexShrink: 0, maxWidth: '100%' }}>
                  <Badge variant="light">{t('find.youHaveIt')}</Badge>
                  <Anchor
                    size="sm"
                    component={Link}
                    to={`/c/${collectionId}/series/${here.copiedAs}`}
                    aria-describedby={`${uid}-${s.id}`}
                    onClick={onClose}
                  >
                    {t('find.openYours')}
                  </Anchor>
                </Stack>
              ) : link ? (
                <Button
                  size="xs"
                  style={{ flexShrink: 0, maxWidth: '100%' }}
                  aria-describedby={`${uid}-${s.id}`}
                  loading={busy === s.id}
                  onClick={() => act(s.id)}
                >
                  {t('find.link')}
                </Button>
              ) : (
                !here.sameNameAs && (
                  <Button
                    size="xs"
                    style={{ flexShrink: 0, maxWidth: '100%' }}
                    aria-describedby={`${uid}-${s.id}`}
                    loading={busy === s.id}
                    onClick={() => act(s.id)}
                  >
                    {t('find.copy')}
                  </Button>
                )
              )}
            </Group>
          </Paper>
        ))}
      </Stack>
    </Modal>
  );
}
