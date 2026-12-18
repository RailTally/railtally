// "Find in the community catalog" (docs/community-catalog.md §7.3): search catalog.railtally.app
// through this server by catalog number, barcode or words, and pick a product. Picking copies it
// into the collection (or reuses the copy) and hands it back to the item form like any existing
// product. Only offered when an administrator has turned on Community catalog.

import { Alert, Badge, Button, Group, Modal, Paper, Stack, Text, TextInput } from '@mantine/core';
import { IconSearch } from '@tabler/icons-react';
import { type FormEvent, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, api, inCollection } from '../lib/api.ts';
import type { ProductView } from '../lib/items.ts';
import { Loading } from './Loading.tsx';

interface CatalogHit {
  id: string;
  name: string;
  catalogNumber: string;
  roadNumber: string | null;
  manufacturerName: string | null;
  scaleName: string | null;
  roadName: string | null;
  licence: string;
  credit: string | null;
  localProductId: string | null;
}

export function CatalogSearch({
  collectionId,
  initial,
  category,
  searchNow = false,
  onClose,
  onPick,
}: {
  collectionId: string;
  initial: string;
  /** Search for `initial` as soon as it opens (a scanned box, 2026-12-16). */
  searchNow?: boolean;
  /** Only products of this category (an item's Edit page: its category can't change). */
  category?: string | undefined;
  onClose: () => void;
  onPick: (product: ProductView) => void;
}) {
  const { t } = useTranslation('items');
  const [query, setQuery] = useState(initial);
  const [hits, setHits] = useState<CatalogHit[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [using, setUsing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const uid = useId();

  const only = category ? `&category=${encodeURIComponent(category)}` : '';
  const search = async (e?: FormEvent) => {
    e?.preventDefault();
    const text = query.trim();
    if (!text) return;
    setBusy(true);
    setError(null);
    // Digits only: a barcode; letters and digits without spaces: a catalog number; else words.
    const param = /^\d{8,14}$/.test(text) ? 'barcode' : /^[\w.-]+$/.test(text) && /\d/.test(text) ? 'catalog' : 'q';
    try {
      const res = await api<{ items: CatalogHit[] }>(
        inCollection(collectionId, `/catalog/search?${param}=${encodeURIComponent(text)}${only}`),
      );
      // A catalog-number search that finds nothing tries the words too.
      if (!res.items.length && param === 'catalog') {
        const words = await api<{ items: CatalogHit[] }>(
          inCollection(collectionId, `/catalog/search?q=${encodeURIComponent(text)}${only}`),
        );
        setHits(words.items);
      } else setHits(res.items);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('catalog.failed'));
    } finally {
      setBusy(false);
    }
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as it opens
  useEffect(() => {
    if (searchNow) void search();
  }, []);

  const use = async (hit: CatalogHit) => {
    setUsing(hit.id);
    setError(null);
    try {
      const res = await api<{ product: ProductView }>(inCollection(collectionId, '/catalog/use'), {
        method: 'POST',
        body: { id: hit.id, ...(category ? { category } : {}) },
      });
      onPick(res.product);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('catalog.failed'));
    } finally {
      setUsing(null);
    }
  };

  return (
    <Modal opened onClose={onClose} title={t('catalog.title')} size="lg">
      <Stack gap="sm">
        <Text size="sm" c="dimmed">
          {t('catalog.intro')}
        </Text>
        <form onSubmit={search}>
          <Group gap="xs" align="flex-end">
            <TextInput
              style={{ flex: 1 }}
              label={t('catalog.searchLabel')}
              placeholder={t('catalog.searchPlaceholder')}
              value={query}
              onChange={(e) => setQuery(e.currentTarget.value)}
              data-autofocus
            />
            <Button type="submit" leftSection={<IconSearch size={16} />} loading={busy}>
              {t('catalog.search')}
            </Button>
          </Group>
        </form>
        {error && <Alert color="red">{error}</Alert>}
        {busy && !hits && <Loading size="sm" />}
        {hits && hits.length === 0 && (
          <Text size="sm" c="dimmed">
            {t('catalog.none')}
          </Text>
        )}
        {hits?.map((h) => (
          <Paper key={h.id} withBorder p="sm" radius="md">
            {/* The details take the room the button leaves, but at least 12rem: on a narrow phone the
                button drops below them instead of squeezing them (or the badge) to a sliver. Long
                unbroken names and numbers wrap anywhere rather than running under the button. */}
            <Group justify="space-between" wrap="wrap" align="flex-start">
              <Stack gap={2} align="flex-start" style={{ flex: '1 1 12rem', minWidth: 0, overflowWrap: 'anywhere' }}>
                <Text size="sm" fw={500} id={`${uid}-${h.id}`}>
                  {h.name}
                </Text>
                <Text size="xs" c="dimmed">
                  {[
                    h.manufacturerName,
                    h.catalogNumber,
                    h.scaleName,
                    [h.roadName, h.roadNumber].filter(Boolean).join(' '),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </Text>
                {h.credit && (
                  <Text size="xs" c="dimmed">
                    {h.credit}
                  </Text>
                )}
                {h.localProductId && (
                  <Badge size="sm" variant="light" mt={4}>
                    {t('catalog.inYours')}
                  </Badge>
                )}
              </Stack>
              <Button
                size="xs"
                variant="light"
                style={{ flexShrink: 0, maxWidth: '100%' }}
                aria-describedby={`${uid}-${h.id}`}
                loading={using === h.id}
                onClick={() => use(h)}
              >
                {t('catalog.use')}
              </Button>
            </Group>
          </Paper>
        ))}
      </Stack>
    </Modal>
  );
}
