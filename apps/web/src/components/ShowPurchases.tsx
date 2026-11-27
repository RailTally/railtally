// Buying at a show (roadmap 3.4, decided 2026-11-27): the quick-add form, "Bought it" for a
// wishlist item, and the list of purchases waiting to sync. Everything is saved on the
// phone first (the outbox) and sent when there's a connection; each becomes a draft to
// review at home. Every field is optional. Names can't be looked up offline, so maker and
// road are typed and matched to your lists when they sync.

import { Alert, Badge, Button, FileButton, Group, Modal, Paper, Select, Stack, Text, TextInput } from '@mantine/core';
import { useNetwork } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import { normalizeCode, normalizeName } from '@railtally/core/normalize';
import { IconCamera, IconCloudUpload, IconInfoCircle } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import { todayLocal } from '../lib/dates.ts';
import { categoryOptions } from '../lib/labels.ts';
import { formatMoney } from '../lib/money.ts';
import {
  addToOutbox,
  clearSynced,
  listOutbox,
  type OutboxEntry,
  type QuickAddData,
  type ShowItem,
  syncOutbox,
} from '../lib/offline.ts';
import type { Category } from '../lib/queries.ts';
import { uuidv7 } from '../lib/uuid.ts';
import { type Money, MoneyInput } from './inputs.tsx';

export const outboxKey = (collectionId: string) => ['outbox', collectionId];

/** The outbox for this collection, and syncing it whenever there's a connection. */
export function useOutbox(collectionId: string) {
  const queryClient = useQueryClient();
  const { online } = useNetwork();
  const list = useQuery({
    queryKey: outboxKey(collectionId),
    queryFn: () => listOutbox(collectionId),
    networkMode: 'always',
    enabled: !!collectionId,
  });
  const sync = useCallback(async () => {
    if (!collectionId) return { sent: 0, failed: 0 };
    const r = await syncOutbox(collectionId);
    await queryClient.invalidateQueries({ queryKey: outboxKey(collectionId) });
    if (r.sent) await queryClient.invalidateQueries({ queryKey: [collectionId] });
    return r;
  }, [collectionId, queryClient]);
  const waiting = (list.data ?? []).filter((e) => e.state !== 'synced').length;
  useEffect(() => {
    if (!online || waiting === 0) return;
    sync().catch(() => {});
    const timer = setInterval(() => sync().catch(() => {}), 2 * 60 * 1000);
    return () => clearInterval(timer);
  }, [online, waiting, sync]);
  return { entries: list.data ?? [], waiting, sync, refresh: () => list.refetch() };
}

const OFFLINE_NOTE =
  "Names can't be looked up without signal: maker and road are matched to your lists when this syncs. It arrives as a draft to check at home.";

export function QuickAddModal({
  opened,
  collectionId,
  currency,
  onClose,
}: {
  opened: boolean;
  collectionId: string;
  currency: string;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [category, setCategory] = useState<Category>('rolling_stock');
  const [name, setName] = useState('');
  const [maker, setMaker] = useState('');
  const [catalogNumber, setCatalogNumber] = useState('');
  const [roadName, setRoadName] = useState('');
  const [roadNumber, setRoadNumber] = useState('');
  const [price, setPrice] = useState<Money | null>(null);
  const [seller, setSeller] = useState('');
  const [boughtOn, setBoughtOn] = useState(todayLocal());
  const [photo, setPhoto] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);

  const reset = () => {
    setName('');
    setMaker('');
    setCatalogNumber('');
    setRoadName('');
    setRoadNumber('');
    setPrice(null);
    setPhoto(null);
    // Seller, date and type often repeat for the next purchase at the same show: kept.
  };
  const t = (v: string) => v.trim() || null;

  const save = async () => {
    setBusy(true);
    try {
      const data: QuickAddData = {
        category,
        name: t(name),
        maker: t(maker),
        catalogNumber: t(catalogNumber),
        roadName: t(roadName),
        roadNumber: t(roadNumber),
        price,
        seller: t(seller),
        boughtOn: /^\d{4}-\d{2}-\d{2}$/.test(boughtOn) ? boughtOn : null,
      };
      const label =
        [data.name, data.maker, data.catalogNumber && `#${data.catalogNumber}`].filter(Boolean).join(' · ') ||
        'Show purchase';
      await addToOutbox({
        clientOpId: uuidv7(),
        collectionId,
        createdAt: Date.now(),
        state: 'waiting',
        kind: 'quick_add',
        data,
        photo,
        label,
      });
      await queryClient.invalidateQueries({ queryKey: outboxKey(collectionId) });
      notifications.show({ color: 'rtgreen', message: `Saved on this phone: ${label}` });
      reset();
      onClose();
    } catch {
      notifications.show({ color: 'red', message: "Couldn't save it on this phone." });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal opened={opened} onClose={onClose} title="Add a purchase" fullScreen={false} size="lg">
      <Stack gap="sm">
        <Alert color="gray" variant="light" icon={<IconInfoCircle size={18} />} py={6}>
          <Text size="xs">{OFFLINE_NOTE} Every field is optional.</Text>
        </Alert>
        <Group grow align="flex-start">
          <Select
            label="Type"
            data={categoryOptions()}
            value={category}
            allowDeselect={false}
            onChange={(v) => setCategory((v ?? 'rolling_stock') as Category)}
          />
          <TextInput
            label="Name"
            placeholder="SD40-2, 50' boxcar…"
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
          />
        </Group>
        <Group grow align="flex-start">
          <TextInput label="Maker" placeholder="Kato" value={maker} onChange={(e) => setMaker(e.currentTarget.value)} />
          <TextInput
            label="Catalog #"
            value={catalogNumber}
            onChange={(e) => setCatalogNumber(e.currentTarget.value)}
            autoCapitalize="characters"
          />
        </Group>
        <Group grow align="flex-start">
          <TextInput
            label="Road name or mark"
            placeholder="Norfolk Southern, NS"
            value={roadName}
            onChange={(e) => setRoadName(e.currentTarget.value)}
          />
          <TextInput
            label="Road #"
            value={roadNumber}
            onChange={(e) => setRoadNumber(e.currentTarget.value)}
            inputMode="numeric"
          />
        </Group>
        <Group grow align="flex-start">
          <MoneyInput label="Price paid" currency={currency} value={price} onChange={setPrice} inputMode="decimal" />
          <TextInput
            label="Bought on"
            type="date"
            value={boughtOn}
            onChange={(e) => setBoughtOn(e.currentTarget.value)}
          />
        </Group>
        <TextInput
          label="Seller / show"
          placeholder="Table 12, Greenberg's show"
          value={seller}
          onChange={(e) => setSeller(e.currentTarget.value)}
        />
        <Group gap="xs">
          <FileButton onChange={setPhoto} accept="image/*" capture="environment">
            {(props) => (
              <Button {...props} variant="light" leftSection={<IconCamera size={16} />}>
                {photo ? 'Retake photo' : 'Add photo'}
              </Button>
            )}
          </FileButton>
          {photo && (
            <Text size="xs" c="dimmed">
              Photo ready ({Math.round(photo.size / 1000)} KB); it uploads when this syncs.
            </Text>
          )}
        </Group>
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={busy} onClick={save} size="md">
            Save purchase
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

export function BoughtItModal({
  item,
  collectionId,
  currency,
  onClose,
}: {
  item: ShowItem | null;
  collectionId: string;
  currency: string;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [price, setPrice] = useState<Money | null>(null);
  const [seller, setSeller] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (item) {
      setPrice(null);
      setSeller('');
    }
  }, [item]);
  if (!item) return null;
  const save = async () => {
    setBusy(true);
    try {
      await addToOutbox({
        clientOpId: uuidv7(),
        collectionId,
        createdAt: Date.now(),
        state: 'waiting',
        kind: 'wishlist_bought',
        data: { itemId: item.id, price, seller: seller.trim() || null, boughtOn: todayLocal() },
        label: item.name,
      });
      await queryClient.invalidateQueries({ queryKey: outboxKey(collectionId) });
      notifications.show({ color: 'rtgreen', message: `Saved on this phone: bought ${item.name}` });
      onClose();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal opened onClose={onClose} title={`Bought: ${item.name}`}>
      <Stack gap="sm">
        {item.wishlistMaxPriceMinor != null && (
          <Text size="sm">
            Your max was <b>{formatMoney(item.wishlistMaxPriceMinor, item.wishlistCurrency ?? currency)}</b>.
          </Text>
        )}
        <MoneyInput
          label="Price paid (optional)"
          currency={currency}
          value={price}
          onChange={setPrice}
          inputMode="decimal"
        />
        <TextInput label="Seller / show (optional)" value={seller} onChange={(e) => setSeller(e.currentTarget.value)} />
        <Text size="xs" c="dimmed">
          It moves off your wishlist as a draft to check at home, once it syncs.
        </Text>
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={busy} onClick={save} size="md">
            Bought it
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

/** What was bought at the show, and whether it has synced. */
export function PurchasesList({
  collectionId,
  entries,
  onSync,
}: {
  collectionId: string;
  entries: OutboxEntry[];
  onSync: () => Promise<{ sent: number; failed: number }>;
}) {
  const queryClient = useQueryClient();
  const { online } = useNetwork();
  const [busy, setBusy] = useState(false);
  const waiting = entries.filter((e) => e.state !== 'synced').length;
  if (entries.length === 0) {
    return <Text c="dimmed">Nothing bought yet. Use “Add purchase”, or “Bought it” on a wishlist item.</Text>;
  }
  return (
    <Stack gap="xs">
      <Group justify="space-between">
        <Text size="sm">
          {waiting
            ? `${waiting} waiting to sync${online ? '' : ' (sends when you have signal)'}`
            : 'All synced: find them under Items > Drafts.'}
        </Text>
        <Group gap="xs">
          {waiting > 0 && online && (
            <Button
              size="xs"
              leftSection={<IconCloudUpload size={14} />}
              loading={busy}
              onClick={async () => {
                setBusy(true);
                const r = await onSync().finally(() => setBusy(false));
                if (r.failed) notifications.show({ color: 'red', message: 'Some purchases could not be sent yet.' });
              }}
            >
              Sync now
            </Button>
          )}
          {waiting < entries.length && (
            <Button
              size="xs"
              variant="subtle"
              color="gray"
              onClick={async () => {
                await clearSynced(collectionId);
                await queryClient.invalidateQueries({ queryKey: outboxKey(collectionId) });
              }}
            >
              Clear synced
            </Button>
          )}
        </Group>
      </Group>
      {entries.map((e) => (
        <Paper key={e.clientOpId} withBorder p="sm" radius="md">
          <Group justify="space-between" wrap="nowrap">
            <div style={{ minWidth: 0 }}>
              <Text fw={600} truncate>
                {e.kind === 'wishlist_bought' ? `Bought from wishlist: ${e.label}` : e.label}
              </Text>
              <Text size="xs" c="dimmed">
                {[
                  e.data.price && formatMoney(e.data.price.amountMinor, e.data.price.currency),
                  e.data.seller,
                  e.photo ? 'photo' : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
              {e.error && (
                <Text size="xs" c="red">
                  {e.error}
                </Text>
              )}
            </div>
            <Badge color={e.state === 'synced' ? 'rtgreen' : 'gray'} variant="light" style={{ flexShrink: 0 }}>
              {e.state === 'synced' ? 'Synced' : e.state === 'photo' ? 'Photo waiting' : 'Waiting'}
            </Badge>
          </Group>
        </Paper>
      ))}
    </Stack>
  );
}

/** Purchases typed today, as search results, so a second one warns too. */
export function outboxAsItems(entries: OutboxEntry[]): ShowItem[] {
  return entries
    .filter((e): e is Extract<OutboxEntry, { kind: 'quick_add' }> => e.kind === 'quick_add')
    .map((e) => ({
      id: e.clientOpId,
      status: 'owned' as const,
      category: e.data.category ?? 'rolling_stock',
      isSet: false,
      partOfSetId: null,
      name: e.data.name ?? e.label,
      nameNorm: normalizeName(e.data.name ?? e.label) ?? '',
      manufacturer: e.data.maker ?? null,
      catalogNumber: e.data.catalogNumber ?? null,
      catalogNumberNorm: normalizeCode(e.data.catalogNumber),
      scale: null,
      road: e.data.roadName ?? null,
      reportingMark: null,
      roadNumber: e.data.roadNumber ?? null,
      roadNumberNorm: normalizeCode(e.data.roadNumber),
      etaOn: null,
      etaPrecision: null,
      wishlistMaxPriceMinor: null,
      wishlistCurrency: null,
      wishlistPriority: null,
      photoId: null,
      barcodes: [],
      boughtToday: true,
    }));
}
