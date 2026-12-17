// Buying at a show (roadmap 3.4, decided 2026-11-27): the quick-add form, "Bought it" for a
// wishlist item, and the list of purchases waiting to sync. Everything is saved on the
// phone first (the outbox) and sent when there's a connection; each becomes a draft to
// review at home. Every field is optional. Names can't be looked up offline, so maker and
// road are typed and matched to your lists when they sync.

import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Group,
  Modal,
  NumberInput,
  Paper,
  SegmentedControl,
  Select,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import { useNetwork } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import { normalizeBarcode, normalizeCode, normalizeName } from '@railtally/core/normalize';
import {
  IconBarcode,
  IconCamera,
  IconCloudUpload,
  IconCopy,
  IconInfoCircle,
  IconPlus,
  IconTrash,
} from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import i18n from '../i18n/index.ts';
import { useAuthStatus } from '../lib/auth.ts';
import { type CollectionPrefixRule, guessBarcode } from '../lib/barcode-guess.ts';
import { todayLocal } from '../lib/dates.ts';
import { categoryOptions } from '../lib/labels.ts';
import { formatMoney } from '../lib/money.ts';
import {
  addToOutbox,
  clearSynced,
  type DeviceCopy,
  entryItemIds,
  formatBytes,
  inDeviceCopy,
  listOutbox,
  type OutboxEntry,
  type ShowItem,
  syncOutbox,
} from '../lib/offline.ts';
import type { Category } from '../lib/queries.ts';
import { scanShow } from '../lib/show-search.ts';
import { uuidv7 } from '../lib/uuid.ts';
import { BarcodeScanner } from './BarcodeScanner.tsx';
import { FileButton } from './FileButton.tsx';
import { InputGuard, type Money, MoneyInput, useInputGuard } from './inputs.tsx';

export const outboxKey = (collectionId: string) => ['outbox', collectionId];

/** The outbox for this collection, and syncing it whenever there's a connection. */
export function useOutbox(collectionId: string) {
  const queryClient = useQueryClient();
  const userId = useAuthStatus().data?.user?.id ?? null;
  const { online } = useNetwork();
  const list = useQuery({
    queryKey: outboxKey(collectionId),
    queryFn: () => listOutbox(collectionId, userId),
    networkMode: 'always',
    enabled: !!collectionId,
  });
  const sync = useCallback(async () => {
    if (!collectionId) return { sent: 0, failed: 0 };
    const r = await syncOutbox(collectionId, userId);
    await queryClient.invalidateQueries({ queryKey: outboxKey(collectionId) });
    if (r.sent) await queryClient.invalidateQueries({ queryKey: [collectionId] });
    return r;
  }, [collectionId, queryClient, userId]);
  const waiting = (list.data ?? []).filter((e) => e.state !== 'synced').length;
  useEffect(() => {
    if (!online || waiting === 0) return;
    sync().catch(() => {});
    const timer = setInterval(() => sync().catch(() => {}), 2 * 60 * 1000);
    return () => clearInterval(timer);
  }, [online, waiting, sync]);
  return { entries: list.data ?? [], waiting, sync, refresh: () => list.refetch() };
}

interface PurchaseRow {
  key: number;
  category: Category;
  name: string;
  maker: string;
  catalogNumber: string;
  roadName: string;
  roadNumber: string;
  price: Money | null;
  /** Share of a one-price lot (a locomotive counts as 3, like sets). */
  share: number;
  barcode: string;
  /** Name/maker/catalog were filled from a known box barcode (to check). */
  fromBox: boolean;
  /** Maker/catalog were guessed from the barcode's prefix (to check). */
  guessed: boolean;
  /** What the guess put in maker/catalog ('' = left alone), so a new scan replaces only that. */
  guessedFill?: { maker: string; catalogNumber: string };
}

const shareFor = (c: Category) => (c === 'locomotive' ? 3 : 1);
let rowKey = 1;
const blankRow = (category: Category = 'rolling_stock'): PurchaseRow => ({
  key: rowKey++,
  category,
  name: '',
  maker: '',
  catalogNumber: '',
  roadName: '',
  roadNumber: '',
  price: null,
  share: shareFor(category),
  barcode: '',
  fromBox: false,
  guessed: false,
});

/**
 * Add a purchase: one item or several bought together (decided 2026-11-27). Seller, date
 * and photo are shared; the price is per item or one price for the lot, split evenly.
 * "Same again" copies a row with the road number cleared, for a run of cars. Everything is
 * optional, so a rushed entry still captures what you had time for.
 */
/** About what this row gets of the total (display only; the server does the exact split). */
function previewShare(total: Money | null, rows: PurchaseRow[], key: number): string {
  const sum = rows.reduce((a, r) => a + r.share, 0);
  const row = rows.find((r) => r.key === key);
  if (!total || !row || sum === 0) return i18n.t('show:purchase.shareOfTotal');
  return i18n.t('show:purchase.approx', {
    amount: formatMoney(Math.round((total.amountMinor * row.share) / sum), total.currency),
  });
}

export function QuickAddModal({
  opened,
  collectionId,
  currency,
  onClose,
  items = [],
  initialBarcode = null,
  initialFill = null,
  prefixRules,
}: {
  opened: boolean;
  collectionId: string;
  currency: string;
  onClose: () => void;
  /** The offline copy, to recognise a scanned barcode. */
  items?: ShowItem[];
  /** Opened from an unknown scan: the first row starts with this barcode. */
  initialBarcode?: string | null;
  /** Opened from the community catalog's product for that barcode: its facts, to check. */
  initialFill?: { name: string; maker: string; catalogNumber: string; category: Category } | null;
  /** Barcode prefix rules from the offline copy, to suggest a maker for a code nobody knows. */
  prefixRules?: CollectionPrefixRule[] | undefined;
}) {
  const { t } = useTranslation('show');
  const guard = useInputGuard();
  const userId = useAuthStatus().data?.user?.id ?? null;
  const queryClient = useQueryClient();
  const [rows, setRows] = useState<PurchaseRow[]>(() => [blankRow()]);
  const [scanFor, setScanFor] = useState<number | null>(null);
  /**
   * The row without what the last guess filled in, field by field, where the field still holds
   * the guess: a new scan replaces those, and the same scan again marks them afresh. A field the
   * user changed stays (Codex reviews of f91b25d and 6e10d37).
   */
  const withoutGuess = (r: PurchaseRow): PurchaseRow => {
    const was = r.guessedFill;
    return {
      ...r,
      maker: was?.maker && r.maker === was.maker ? '' : r.maker,
      catalogNumber: was?.catalogNumber && r.catalogNumber === was.catalogNumber ? '' : r.catalogNumber,
      guessed: false,
      guessedFill: undefined,
    };
  };
  /** What a code's prefix suggests for a row: fills only the empty maker and product number. */
  const withGuess = (row: PurchaseRow, code: string): PurchaseRow => {
    const guess = guessBarcode(code, prefixRules);
    const r = withoutGuess(row);
    const ownMaker = r.maker;
    const ownNumber = r.catalogNumber;
    const fill = {
      maker: ownMaker ? '' : (guess?.manufacturerName ?? ''),
      catalogNumber: ownNumber ? '' : (guess?.productNumber ?? ''),
    };
    const maker = ownMaker || fill.maker;
    const catalogNumber = ownNumber || fill.catalogNumber;
    // "Guessed" only when the guess filled something in (Antigravity review of c1da3fc).
    if (!fill.maker && !fill.catalogNumber)
      return { ...r, barcode: code, maker, catalogNumber, guessed: false, guessedFill: undefined };
    return { ...r, barcode: code, maker, catalogNumber, guessed: true, guessedFill: fill };
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the modal opens with a scan, not as the rules or row change
  useEffect(() => {
    if (!opened || !initialBarcode) return;
    if (initialFill)
      setRows([
        {
          ...blankRow(initialFill.category),
          barcode: initialBarcode,
          name: initialFill.name,
          maker: initialFill.maker,
          catalogNumber: initialFill.catalogNumber,
          fromBox: true,
        },
      ]);
    else setRows([withGuess(blankRow(), initialBarcode)]);
  }, [opened, initialBarcode, initialFill]);
  /** Sets a row's barcode; a known one fills empty fields from what that box should hold. */
  const setBarcode = (key: number, code: string) => {
    const known = scanShow(items, code)[0]?.item;
    setRows((rs) =>
      rs.map((r) => {
        if (r.key !== key) return r;
        if (!known) return withGuess(r, code);
        return {
          ...withoutGuess(r),
          barcode: code,
          category: known.category,
          share: shareFor(known.category),
          name: r.name || known.name,
          maker: withoutGuess(r).maker || (known.manufacturer ?? ''),
          catalogNumber: withoutGuess(r).catalogNumber || (known.catalogNumber ?? ''),
          fromBox: true,
        };
      }),
    );
  };
  const [priceMode, setPriceMode] = useState<'each' | 'total'>('each');
  const [total, setTotal] = useState<Money | null>(null);
  const [seller, setSeller] = useState('');
  const [boughtOn, setBoughtOn] = useState(todayLocal());
  const [photo, setPhoto] = useState<File | null>(null);
  const [focusRoad, setFocusRoad] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  const update = (key: number, patch: Partial<PurchaseRow>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const sameAgain = (r: PurchaseRow) => {
    // The copy's maker and number are its own: no guess to take back on its first scan (Codex, 4f7a5c4).
    const copy = {
      ...r,
      key: rowKey++,
      roadNumber: '',
      barcode: '',
      fromBox: false,
      guessed: false,
      guessedFill: undefined,
    };
    setRows((rs) => {
      const i = rs.findIndex((x) => x.key === r.key);
      return [...rs.slice(0, i + 1), copy, ...rs.slice(i + 1)];
    });
    setFocusRoad(copy.key);
  };
  const reset = () => {
    // Seller, date, price mode and the last type often repeat at the same show: kept.
    setRows([blankRow(rows[rows.length - 1]?.category)]);
    setTotal(null);
    setPhoto(null);
  };
  const trimmed = (v: string) => v.trim() || null;

  const save = async () => {
    if (guard.blocked()) return;
    setBusy(true);
    try {
      const items = rows.map((r) => ({
        category: r.category,
        name: trimmed(r.name),
        maker: trimmed(r.maker),
        catalogNumber: trimmed(r.catalogNumber),
        roadName: trimmed(r.roadName),
        roadNumber: trimmed(r.roadNumber),
        price: priceMode === 'each' ? r.price : null,
        barcode: trimmed(r.barcode),
        ...(priceMode === 'total' ? { costWeight: r.share } : {}),
      }));
      const first = items[0];
      const firstLabel =
        [first?.name, first?.maker, first?.catalogNumber && t('purchase.catalog', { number: first.catalogNumber })]
          .filter(Boolean)
          .join(' · ') || t('purchase.showPurchase');
      const label =
        items.length > 1 ? t('purchase.andMore', { first: firstLabel, count: items.length - 1 }) : firstLabel;
      await addToOutbox({
        clientOpId: uuidv7(),
        collectionId,
        userId,
        createdAt: Date.now(),
        state: 'waiting',
        kind: 'quick_add_lot',
        data: {
          items,
          totalPrice: priceMode === 'total' ? total : null,
          seller: trimmed(seller),
          boughtOn: /^\d{4}-\d{2}-\d{2}$/.test(boughtOn) ? boughtOn : null,
        },
        photo,
        label,
      });
      await queryClient.invalidateQueries({ queryKey: outboxKey(collectionId) });
      notifications.show({
        color: 'rtgreen',
        message:
          items.length === 1 ? t('purchase.savedOne', { label }) : t('purchase.savedMany', { count: items.length }),
      });
      reset();
      onClose();
    } catch {
      notifications.show({ color: 'red', message: t('purchase.saveFailed') });
    } finally {
      setBusy(false);
    }
  };

  return (
    <InputGuard value={guard}>
      <Modal opened={opened} onClose={onClose} title={t('purchase.title')} size="lg">
        <Stack gap="sm">
          <Alert color="gray" variant="light" icon={<IconInfoCircle size={18} />} py={6}>
            <Text size="xs">
              {t('purchase.offlineNote')}
              {t('purchase.optional')}
            </Text>
          </Alert>
          <Group grow align="flex-start">
            <TextInput
              label={t('purchase.seller')}
              placeholder={t('purchase.sellerPlaceholder')}
              value={seller}
              onChange={(e) => setSeller(e.currentTarget.value)}
            />
            <TextInput
              label={t('purchase.boughtOn')}
              type="date"
              value={boughtOn}
              onChange={(e) => setBoughtOn(e.currentTarget.value)}
            />
          </Group>
          <SegmentedControl
            aria-label={t('purchase.priceModeLabel')}
            fullWidth
            value={priceMode}
            onChange={(v) => setPriceMode(v as 'each' | 'total')}
            data={[
              { value: 'each', label: t('purchase.priceEach') },
              { value: 'total', label: t('purchase.priceTotal') },
            ]}
          />
          {priceMode === 'total' && (
            <MoneyInput
              label={rows.length > 1 ? t('purchase.totalPaidFor', { count: rows.length }) : t('purchase.totalPaid')}
              description={rows.length > 1 ? t('purchase.splitHint') : undefined}
              currency={currency}
              value={total}
              onChange={setTotal}
              inputMode="decimal"
            />
          )}

          {rows.map((r, i) => (
            <Paper key={r.key} withBorder p="xs" radius="md">
              <Group justify="space-between" mb={4}>
                <Text size="sm" fw={600}>
                  {t('purchase.item', { n: i + 1 })}
                </Text>
                <Group gap={4}>
                  <Button
                    size="compact-sm"
                    variant="light"
                    leftSection={<IconCopy size={14} />}
                    onClick={() => sameAgain(r)}
                  >
                    {t('purchase.sameAgain')}
                  </Button>
                  {rows.length > 1 && (
                    <ActionIcon
                      variant="subtle"
                      color="red"
                      aria-label={t('purchase.removeItem', { n: i + 1 })}
                      onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}
                    >
                      <IconTrash size={16} />
                    </ActionIcon>
                  )}
                </Group>
              </Group>
              <Stack gap={6}>
                <Group grow align="flex-start" gap="xs">
                  <Select
                    aria-label={t('purchase.type')}
                    data={categoryOptions()}
                    value={r.category}
                    allowDeselect={false}
                    onChange={(v) => {
                      const category = (v ?? 'rolling_stock') as Category;
                      update(r.key, { category, share: shareFor(category) });
                    }}
                  />
                  <TextInput
                    aria-label={t('purchase.name')}
                    placeholder={t('purchase.namePlaceholder')}
                    value={r.name}
                    onChange={(e) => update(r.key, { name: e.currentTarget.value })}
                  />
                </Group>
                <Group grow align="flex-start" gap="xs">
                  <TextInput
                    aria-label={t('purchase.maker')}
                    placeholder={t('purchase.maker')}
                    value={r.maker}
                    onChange={(e) => update(r.key, { maker: e.currentTarget.value, guessed: false })}
                  />
                  <TextInput
                    aria-label={t('purchase.catalogLabel')}
                    placeholder={t('purchase.catalogPlaceholder')}
                    value={r.catalogNumber}
                    onChange={(e) => update(r.key, { catalogNumber: e.currentTarget.value, guessed: false })}
                  />
                </Group>
                <Group grow align="flex-start" gap="xs">
                  <TextInput
                    aria-label={t('purchase.road')}
                    placeholder={t('purchase.roadPlaceholder')}
                    value={r.roadName}
                    onChange={(e) => update(r.key, { roadName: e.currentTarget.value })}
                  />
                  <TextInput
                    aria-label={t('purchase.roadNumber')}
                    placeholder={t('purchase.roadNumberPlaceholder')}
                    inputMode="numeric"
                    autoFocus={focusRoad === r.key}
                    value={r.roadNumber}
                    onChange={(e) => update(r.key, { roadNumber: e.currentTarget.value })}
                  />
                </Group>
                <TextInput
                  aria-label={t('purchase.barcode')}
                  placeholder={t('purchase.barcode')}
                  inputMode="numeric"
                  value={r.barcode}
                  // The guess's mark stays with the maker/number it filled until the new code is in (blur).
                  onChange={(e) => update(r.key, { barcode: e.currentTarget.value, fromBox: false })}
                  onBlur={(e) => e.currentTarget.value.trim() && setBarcode(r.key, e.currentTarget.value.trim())}
                  rightSection={
                    <ActionIcon
                      variant="subtle"
                      aria-label={t('purchase.scanBarcode')}
                      onClick={() => setScanFor(r.key)}
                    >
                      <IconBarcode size={18} />
                    </ActionIcon>
                  }
                />
                {r.fromBox && (
                  <Text size="xs" c="brass">
                    {t('purchase.fromBox')}
                  </Text>
                )}
                {r.guessed && !r.fromBox && (
                  <Text size="xs" c="brass">
                    {t('purchase.fromPrefix')}
                  </Text>
                )}
                {priceMode === 'each' && (
                  <MoneyInput
                    aria-label={t('purchase.price')}
                    placeholder={t('purchase.price')}
                    currency={currency}
                    value={r.price}
                    onChange={(m) => update(r.key, { price: m })}
                    inputMode="decimal"
                  />
                )}
                {priceMode === 'total' && rows.length > 1 && (
                  <Group gap="xs" wrap="nowrap">
                    <NumberInput
                      aria-label={t('purchase.shareFor', { n: i + 1 })}
                      w={90}
                      min={0}
                      max={1000}
                      value={r.share}
                      onChange={(v) => update(r.key, { share: Math.max(0, Number(v) || 0) })}
                      leftSection={<Text size="xs">×</Text>}
                    />
                    <Text size="sm" c="dimmed">
                      {previewShare(total, rows, r.key)}
                    </Text>
                  </Group>
                )}
              </Stack>
            </Paper>
          ))}
          <Button
            variant="light"
            leftSection={<IconPlus size={16} />}
            onClick={() => setRows((rs) => [...rs, blankRow(rs[rs.length - 1]?.category)])}
          >
            {t('purchase.addAnother')}
          </Button>

          <Group gap="xs">
            <FileButton onChange={setPhoto} accept="image/*" capture="environment">
              {(props) => (
                <Button {...props} variant="default" leftSection={<IconCamera size={16} />}>
                  {photo ? t('purchase.retake') : t('purchase.addPhoto')}
                </Button>
              )}
            </FileButton>
            <Text size="xs" c="dimmed">
              {photo
                ? t(rows.length > 1 ? 'purchase.photoReadyMany' : 'purchase.photoReadyOne', {
                    size: formatBytes(photo.size),
                  })
                : t('purchase.photoHint')}
            </Text>
          </Group>
          <BarcodeScanner
            opened={scanFor !== null}
            title={t('purchase.scanTitle')}
            onClose={() => setScanFor(null)}
            onDetected={(code) => {
              if (scanFor !== null) setBarcode(scanFor, code);
              setScanFor(null);
            }}
          />
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              {t('purchase.cancel')}
            </Button>
            <Button loading={busy} onClick={save} size="md">
              {rows.length > 1 ? t('purchase.saveMany', { count: rows.length }) : t('purchase.saveOne')}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </InputGuard>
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
  const { t } = useTranslation('show');
  const guard = useInputGuard();
  const userId = useAuthStatus().data?.user?.id ?? null;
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
    if (guard.blocked()) return;
    setBusy(true);
    try {
      await addToOutbox({
        clientOpId: uuidv7(),
        collectionId,
        userId,
        createdAt: Date.now(),
        state: 'waiting',
        kind: 'wishlist_bought',
        data: { itemId: item.id, price, seller: seller.trim() || null, boughtOn: todayLocal() },
        label: item.name,
      });
      await queryClient.invalidateQueries({ queryKey: outboxKey(collectionId) });
      notifications.show({ color: 'rtgreen', message: t('boughtIt.saved', { name: item.name }) });
      onClose();
    } finally {
      setBusy(false);
    }
  };
  return (
    <InputGuard value={guard}>
      <Modal opened onClose={onClose} title={t('boughtIt.title', { name: item.name })}>
        <Stack gap="sm">
          {item.wishlistMaxPriceMinor != null && (
            <Text size="sm">
              <Trans
                t={t}
                i18nKey="boughtIt.max"
                values={{ amount: formatMoney(item.wishlistMaxPriceMinor, item.wishlistCurrency ?? currency) }}
                components={{ b: <b /> }}
              />
            </Text>
          )}
          <MoneyInput
            label={t('boughtIt.price')}
            currency={currency}
            value={price}
            onChange={setPrice}
            inputMode="decimal"
          />
          <TextInput label={t('boughtIt.seller')} value={seller} onChange={(e) => setSeller(e.currentTarget.value)} />
          <Text size="xs" c="dimmed">
            {t('boughtIt.note')}
          </Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              {t('boughtIt.cancel')}
            </Button>
            <Button loading={busy} onClick={save} size="md">
              {t('boughtIt.button')}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </InputGuard>
  );
}

/** What was bought at the show, and whether it has synced. */
export function PurchasesList({
  collectionId,
  entries: all,
  inCopy,
  onSync,
}: {
  collectionId: string;
  entries: OutboxEntry[];
  /** What the device copy has: Clear synced keeps the others for search. */
  inCopy: DeviceCopy;
  onSync: () => Promise<{ sent: number; failed: number }>;
}) {
  const entries = all.filter((e) => !e.hidden);
  const { t } = useTranslation('show');
  const userId = useAuthStatus().data?.user?.id ?? null;
  const queryClient = useQueryClient();
  const { online } = useNetwork();
  const [busy, setBusy] = useState(false);
  const waiting = entries.filter((e) => e.state !== 'synced').length;
  if (entries.length === 0) {
    return <Text c="dimmed">{t('list.empty')}</Text>;
  }
  return (
    <Stack gap="xs">
      <Group justify="space-between">
        <Text size="sm">
          {waiting ? t('list.waiting', { count: waiting }) + (online ? '' : t('list.noSignal')) : t('list.allSynced')}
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
                if (r.failed) notifications.show({ color: 'red', message: t('list.someFailed') });
              }}
            >
              {t('list.syncNow')}
            </Button>
          )}
          {waiting < entries.length && (
            <Button
              size="xs"
              variant="subtle"
              color="gray"
              onClick={async () => {
                await clearSynced(collectionId, userId, inCopy);
                await queryClient.invalidateQueries({ queryKey: outboxKey(collectionId) });
              }}
            >
              {t('list.clearSynced')}
            </Button>
          )}
        </Group>
      </Group>
      {entries.map((e) => (
        <Paper key={e.clientOpId} withBorder p="sm" radius="md">
          <Group justify="space-between" wrap="nowrap">
            <div style={{ minWidth: 0 }}>
              <Text fw={600} truncate>
                {e.kind === 'wishlist_bought' ? t('list.fromWishlist', { label: e.label }) : e.label}
              </Text>
              <Text size="xs" c="dimmed">
                {[entryPrice(e), e.data.seller, e.photo ? t('list.photo') : null].filter(Boolean).join(' · ')}
              </Text>
              {e.error && (
                <Text size="xs" c="red">
                  {e.error}
                </Text>
              )}
            </div>
            <Badge color={e.state === 'synced' ? 'rtgreen' : 'gray'} variant="light" style={{ flexShrink: 0 }}>
              {e.state === 'synced'
                ? t('list.synced')
                : e.state === 'photo'
                  ? t('list.photoWaiting')
                  : t('list.waitingBadge')}
            </Badge>
          </Group>
        </Paper>
      ))}
    </Stack>
  );
}

/**
 * Purchases typed today, as search results, so a second one warns too: those still waiting, and
 * synced ones whose items the device copy doesn't have yet (it refreshes later), so they don't
 * drop out of an offline search in between (pre-beta review 2026-12-10).
 */
export function outboxAsItems(
  entries: OutboxEntry[],
  inCopy: DeviceCopy = { ids: new Set(), generatedAt: null },
): ShowItem[] {
  const pending = entries.filter(
    (e) => e.state !== 'synced' || (entryItemIds(e).length > 0 && !inDeviceCopy(e, inCopy)),
  );
  return pending.flatMap((e) => {
    const rows = e.kind === 'quick_add' ? [e.data] : e.kind === 'quick_add_lot' ? e.data.items : [];
    return rows.map((d, n) => {
      const name = d.name ?? (e.kind === 'quick_add' ? e.label : i18n.t('show:purchase.showPurchase'));
      return {
        id: `${e.clientOpId}:${n}`,
        status: 'owned' as const,
        category: d.category ?? 'rolling_stock',
        isSet: false,
        partOfSetId: null,
        name,
        nameNorm: normalizeName(name) ?? '',
        manufacturer: d.maker ?? null,
        catalogNumber: d.catalogNumber ?? null,
        catalogNumberNorm: normalizeCode(d.catalogNumber),
        scale: null,
        road: d.roadName ?? null,
        reportingMark: null,
        roadNumber: d.roadNumber ?? null,
        roadNumberNorm: normalizeCode(d.roadNumber),
        etaOn: null,
        etaPrecision: null,
        wishlistMaxPriceMinor: null,
        wishlistCurrency: null,
        wishlistPriority: null,
        photoId: null,
        // A scanned box counts too, so scanning a second copy warns (pre-beta review).
        barcodes: d.barcode ? [normalizeBarcode(d.barcode)].filter((b): b is string => Boolean(b)) : [],
        boughtToday: true,
      };
    });
  });
}

/** What was paid, for the purchases list: the lot's total, the items' prices added up, or one price. */
function entryPrice(e: OutboxEntry): string | null {
  if (e.kind === 'quick_add_lot') {
    if (e.data.totalPrice)
      return i18n.t('show:list.lotTotal', {
        amount: formatMoney(e.data.totalPrice.amountMinor, e.data.totalPrice.currency),
        count: e.data.items.length,
      });
    const priced = e.data.items.flatMap((i) => (i.price ? [i.price] : []));
    const items = i18n.t('show:list.items', { count: e.data.items.length });
    if (priced.length === 0) return items;
    const sum = priced.reduce((a, p) => a + p.amountMinor, 0);
    return i18n.t('show:list.itemsSum', { items, amount: formatMoney(sum, priced[0]?.currency ?? 'USD') });
  }
  return e.data.price ? formatMoney(e.data.price.amountMinor, e.data.price.currency) : null;
}
