// Show mode (roadmap 3.3, decided 2026-11-27): full screen, big and simple, for a train
// show with no signal. Always reads this device's offline copy (Prepare for show); with no
// copy yet and a connection, it fetches one for the session and suggests preparing.
// Two sections: Search (with an "already own it" banner) and Wishlist (by priority, max
// prices). No Preorders tab (maintainer, 2026-11-27: a preordered item isn't out yet, so it
// won't be at a show); preorders still show up in search and count in the banner.

import {
  ActionIcon,
  Alert,
  Badge,
  Box,
  Button,
  Group,
  Image,
  Loader,
  Paper,
  SegmentedControl,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { useNetwork } from '@mantine/hooks';
import {
  IconAlertTriangle,
  IconArrowLeft,
  IconBarcode,
  IconInfoCircle,
  IconPhoto,
  IconPlus,
  IconSearch,
} from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router';
import { BarcodeScanner } from '../components/BarcodeScanner.tsx';
import { useOfflineCopy } from '../components/ShowPrepCard.tsx';
import { BoughtItModal, outboxAsItems, PurchasesList, QuickAddModal, useOutbox } from '../components/ShowPurchases.tsx';
import { fuzzyDateLabel } from '../lib/items.ts';
import { CATEGORY_LABELS } from '../lib/labels.ts';
import { formatMoney } from '../lib/money.ts';
import { fetchShowSnapshot, getOfflinePhoto, type ShowItem } from '../lib/offline.ts';
import { ownedWarning, type ShowResult, scanShow, searchShow, wishlistItems } from '../lib/show-search.ts';

type Section = 'search' | 'wishlist' | 'bought';

export function ShowModePage() {
  const { collectionId = '' } = useParams();
  const copy = useOfflineCopy(collectionId);
  const { online } = useNetwork();
  // No copy on this device: borrow a live one for this visit (online only).
  const live = useQuery({
    queryKey: [collectionId, 'show-snapshot'],
    queryFn: () => fetchShowSnapshot(collectionId),
    enabled: copy.isSuccess && !copy.data && online,
  });
  const snapshot = copy.data?.snapshot ?? live.data ?? null;
  const [section, setSection] = useState<Section>('search');
  const [query, setQuery] = useState('');
  const outbox = useOutbox(collectionId);
  const [adding, setAdding] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanned, setScanned] = useState<string | null>(null);
  const [addBarcode, setAddBarcode] = useState<string | null>(null);
  const [buying, setBuying] = useState<ShowItem | null>(null);
  // Purchases typed today count in search too, so buying a second one warns.
  const items = useMemo(
    () => [...(snapshot?.items ?? []), ...outboxAsItems(outbox.entries.filter((e) => e.state !== 'synced'))],
    [snapshot, outbox.entries],
  );
  const results = useMemo(() => searchShow(items, query), [items, query]);
  const wishlist = useMemo(() => wishlistItems(items), [items]);
  const boughtIds = useMemo(
    () =>
      new Map(
        outbox.entries.flatMap((e) =>
          e.kind === 'wishlist_bought' ? [[e.data.itemId, e.state === 'synced'] as const] : [],
        ),
      ),
    [outbox.entries],
  );
  const withPhotos = !!copy.data?.withPhotos;
  const currency = snapshot?.currency ?? 'USD';

  return (
    <Box mih="100dvh" bg="var(--mantine-color-body)">
      <Box
        px="md"
        py="sm"
        style={{
          position: 'sticky',
          top: 0,
          zIndex: 10,
          background: 'var(--mantine-color-body)',
          borderBottom: '1px solid var(--mantine-color-default-border)',
        }}
      >
        <Stack gap="xs" maw={760} mx="auto">
          <Group justify="space-between" wrap="nowrap">
            <div>
              <Title order={3} style={{ whiteSpace: 'nowrap' }}>
                Show mode
              </Title>
              <Text size="xs" c="dimmed">
                {copy.data
                  ? `Offline copy from ${new Date(copy.data.preparedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`
                  : live.data
                    ? 'Live copy (not saved on this device)'
                    : ''}
                {online ? '' : ' · offline'}
              </Text>
            </div>
            <Group gap="xs" wrap="nowrap">
              <Button size="md" leftSection={<IconPlus size={18} />} onClick={() => setAdding(true)}>
                Add purchase
              </Button>
              <Button
                component={Link}
                to={`/c/${collectionId}`}
                variant="default"
                size="md"
                px="sm"
                aria-label="Exit show mode"
              >
                <IconArrowLeft size={18} />
              </Button>
            </Group>
          </Group>
          <SegmentedControl
            fullWidth
            size="md"
            value={section}
            onChange={(v) => setSection(v as Section)}
            data={[
              { value: 'search', label: 'Search' },
              { value: 'wishlist', label: `Wishlist (${wishlist.length})` },
              {
                value: 'bought',
                label: outbox.waiting ? `Bought (${outbox.waiting} to sync)` : `Bought (${outbox.entries.length})`,
              },
            ]}
          />
          {section === 'search' && (
            <TextInput
              size="xl"
              type="search"
              autoFocus
              placeholder="Name, maker, catalog # or road number"
              leftSection={<IconSearch size={22} />}
              rightSectionWidth={56}
              rightSection={
                <ActionIcon size="xl" variant="light" aria-label="Scan a barcode" onClick={() => setScanning(true)}>
                  <IconBarcode size={24} />
                </ActionIcon>
              }
              value={query}
              onChange={(e) => {
                setScanned(null);
                setQuery(e.currentTarget.value);
              }}
              enterKeyHint="search"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
            />
          )}
        </Stack>
      </Box>

      <Stack gap="sm" maw={760} mx="auto" p="md" pb={80}>
        {section === 'bought' ? (
          <PurchasesList collectionId={collectionId} entries={outbox.entries} onSync={outbox.sync} />
        ) : !snapshot ? (
          copy.isLoading || live.isLoading ? (
            <Loader />
          ) : (
            <Alert color="brass" icon={<IconAlertTriangle size={18} />}>
              There's no offline copy on this device yet. Go back to Home and use Prepare for show while you have a
              connection.
            </Alert>
          )
        ) : (
          <>
            {!copy.data && (
              <Alert color="brass" variant="light" icon={<IconAlertTriangle size={18} />}>
                This copy isn't saved on the device. Use Prepare for show on Home before you leave, so this works with
                no signal.
              </Alert>
            )}
            {section === 'search' && scanned && (
              <ScanResult
                code={scanned}
                results={scanShow(items, scanned)}
                collectionId={collectionId}
                withPhotos={withPhotos}
                onAdd={() => {
                  setAddBarcode(scanned);
                  setAdding(true);
                }}
              />
            )}
            {section === 'search' && !scanned && (
              <SearchResults
                query={query}
                results={results}
                collectionId={collectionId}
                withPhotos={withPhotos}
                total={items.length}
              />
            )}
            {section === 'wishlist' &&
              (wishlist.length === 0 ? (
                <Text c="dimmed">Your wishlist is empty.</Text>
              ) : (
                wishlist.map((i) => (
                  <ItemCard
                    key={i.id}
                    item={i}
                    collectionId={collectionId}
                    withPhotos={withPhotos}
                    bought={boughtIds.has(i.id) ? (boughtIds.get(i.id) ? 'synced' : 'waiting') : undefined}
                    onBought={() => setBuying(i)}
                  />
                ))
              ))}
          </>
        )}
      </Stack>
      <QuickAddModal
        opened={adding}
        collectionId={collectionId}
        currency={currency}
        items={snapshot?.items ?? []}
        initialBarcode={addBarcode}
        onClose={() => {
          setAdding(false);
          setAddBarcode(null);
        }}
      />
      <BarcodeScanner
        opened={scanning}
        title="Scan a box"
        onClose={() => setScanning(false)}
        onDetected={(code) => {
          setScanning(false);
          setSection('search');
          setQuery('');
          setScanned(code);
        }}
      />
      <BoughtItModal item={buying} collectionId={collectionId} currency={currency} onClose={() => setBuying(null)} />
    </Box>
  );
}

/** What a scanned box barcode belongs to: a hint, since cases get swapped. */
function ScanResult({
  code,
  results,
  collectionId,
  withPhotos,
  onAdd,
}: {
  code: string;
  results: ShowResult[];
  collectionId: string;
  withPhotos: boolean;
  onAdd: () => void;
}) {
  const warning = ownedWarning(results);
  return (
    <>
      <Text size="sm" c="dimmed">
        Barcode {code}
      </Text>
      {results.length === 0 ? (
        <Paper withBorder p="md" radius="md" bg="var(--mantine-color-rtgreen-light)">
          <Text size="lg" fw={600}>
            Not in your collection or on your wishlist.
          </Text>
          <Text size="sm" mb="sm">
            No item of yours has this barcode on its product. (Barcodes you haven't saved on your products aren't known
            yet.)
          </Text>
          <Button leftSection={<IconPlus size={16} />} onClick={onAdd}>
            Add purchase with this barcode
          </Button>
        </Paper>
      ) : (
        <>
          {warning && (
            <Alert
              color={warning.holding === 'owned' ? 'red' : 'orange'}
              variant="light"
              icon={<IconAlertTriangle size={22} />}
              title={warning.holding === 'owned' ? 'This box is in your collection' : 'You have this on preorder'}
              styles={{ title: { fontSize: 'var(--mantine-font-size-lg)' } }}
            >
              {[
                warning.owned && `${warning.owned} owned`,
                warning.preordered && `${warning.preordered} preordered`,
                warning.wishlist && `${warning.wishlist} on your wishlist`,
              ]
                .filter(Boolean)
                .join(' · ')}
            </Alert>
          )}
          <Alert color="gray" variant="light" icon={<IconInfoCircle size={18} />} py={6}>
            <Text size="sm">
              This is what the box says. Jewel cases get swapped: check the item inside matches (road number, photo).
              One barcode can cover several road numbers.
            </Text>
          </Alert>
          {results.map((r) => (
            <ItemCard key={r.item.id} item={r.item} collectionId={collectionId} withPhotos={withPhotos} />
          ))}
        </>
      )}
    </>
  );
}

function SearchResults({
  query,
  results,
  collectionId,
  withPhotos,
  total,
}: {
  query: string;
  results: ShowResult[];
  collectionId: string;
  withPhotos: boolean;
  total: number;
}) {
  if (!query.trim()) {
    return (
      <Text c="dimmed" size="lg">
        Type to search your {total} items. Tip: a catalog number plus a road number checks for an exact match.
      </Text>
    );
  }
  if (results.length === 0) {
    return (
      <Paper withBorder p="md" radius="md" bg="var(--mantine-color-rtgreen-light)">
        <Text size="lg" fw={600}>
          Nothing matches "{query}".
        </Text>
        <Text size="sm">You don't have it, haven't preordered it, and it's not on your wishlist.</Text>
      </Paper>
    );
  }
  const warning = ownedWarning(results);
  return (
    <>
      {warning && (
        <Alert
          color={warning.level === 'exact' ? (warning.holding === 'owned' ? 'red' : 'orange') : 'brass'}
          variant={warning.level === 'exact' ? 'filled' : 'light'}
          icon={<IconAlertTriangle size={22} />}
          title={BANNER_TITLES[warning.level][warning.holding]}
          styles={{ title: { fontSize: 'var(--mantine-font-size-lg)' } }}
        >
          {[
            warning.owned && `${warning.owned} owned`,
            warning.preordered && `${warning.preordered} preordered`,
            warning.wishlist && `${warning.wishlist} on your wishlist`,
          ]
            .filter(Boolean)
            .join(' · ')}
        </Alert>
      )}
      {results.map((r) => (
        <ItemCard
          key={r.item.id}
          item={r.item}
          collectionId={collectionId}
          withPhotos={withPhotos}
          exact={r.exactModelAndNumber}
        />
      ))}
    </>
  );
}

const BANNER_TITLES = {
  exact: { owned: 'You already have this exact one', preordered: "You've already preordered this one" },
  similar: { owned: 'Already in your collection', preordered: 'You have one of these on preorder' },
} as const;

const STATUS = {
  owned: { label: 'Owned', color: 'red' },
  preordered: { label: 'Preordered', color: 'brass' },
  wishlist: { label: 'Wishlist', color: 'rtgreen' },
} as const;

function ItemCard({
  item: i,
  collectionId,
  withPhotos,
  exact = false,
  bought,
  onBought,
}: {
  item: ShowItem;
  collectionId: string;
  withPhotos: boolean;
  exact?: boolean;
  /** A wishlist item already marked bought on this phone, and whether that has synced. */
  bought?: 'waiting' | 'synced';
  onBought?: () => void;
}) {
  const photo = useOfflinePhotoUrl(collectionId, withPhotos ? i.photoId : null);
  const s = STATUS[i.status];
  const road = [i.road, i.reportingMark && i.reportingMark !== i.road ? i.reportingMark : null, i.roadNumber]
    .filter(Boolean)
    .join(' ');
  return (
    <Paper
      withBorder
      p="sm"
      radius="md"
      style={exact ? { borderColor: 'var(--mantine-color-red-6)', borderWidth: 2 } : undefined}
    >
      <Group wrap="nowrap" align="flex-start" gap="sm">
        {withPhotos && (
          <Box w={72} h={54} style={{ flexShrink: 0 }}>
            {photo ? (
              <Image src={photo} w={72} h={54} radius="sm" fit="cover" alt="" />
            ) : (
              <Box
                w={72}
                h={54}
                bg="var(--mantine-color-default-hover)"
                style={{ borderRadius: 4, display: 'grid', placeItems: 'center' }}
              >
                <IconPhoto size={20} color="var(--mantine-color-dimmed)" />
              </Box>
            )}
          </Box>
        )}
        <Stack gap={2} style={{ flex: 1, minWidth: 0 }}>
          <Group gap={6} wrap="nowrap" justify="space-between">
            <Text fw={700} size="lg" truncate>
              {i.name}
            </Text>
            <Badge
              color={s.color}
              variant={i.status === 'owned' ? 'filled' : 'light'}
              size="lg"
              style={{ flexShrink: 0 }}
            >
              {i.boughtToday ? 'Bought today' : bought ? 'Bought' : i.isSet ? `${s.label} set` : s.label}
            </Badge>
          </Group>
          <Text size="sm">
            {[i.manufacturer, i.catalogNumber && `#${i.catalogNumber}`, i.scale, CATEGORY_LABELS[i.category]]
              .filter(Boolean)
              .join(' · ')}
          </Text>
          {road && (
            <Text size="sm" fw={500}>
              {road}
            </Text>
          )}
          {i.status === 'wishlist' && (
            <Text size="sm">
              {i.wishlistMaxPriceMinor != null ? (
                <>
                  Pay up to <b>{formatMoney(i.wishlistMaxPriceMinor, i.wishlistCurrency ?? 'USD')}</b>
                </>
              ) : (
                'No max price set'
              )}
              {i.wishlistPriority ? ` · priority ${i.wishlistPriority}` : ''}
            </Text>
          )}
          {i.status === 'preordered' && (
            <Text size="sm">Expected {i.etaOn ? fuzzyDateLabel(i.etaOn, i.etaPrecision) : 'date unknown'}</Text>
          )}
          {onBought && !bought && (
            <Button size="sm" variant="light" mt={4} onClick={onBought} style={{ alignSelf: 'flex-start' }}>
              Bought it
            </Button>
          )}
          {bought && (
            <Text size="xs" c="dimmed">
              {bought === 'synced'
                ? "Synced: it's now a draft to check at home."
                : 'Marked bought on this phone; it leaves your wishlist when it syncs.'}
            </Text>
          )}
          {i.partOfSetId && (
            <Text size="xs" c="dimmed">
              Part of a set
            </Text>
          )}
        </Stack>
      </Group>
    </Paper>
  );
}

/** An object URL for a thumbnail saved on the device (null while loading or without one). */
function useOfflinePhotoUrl(collectionId: string, photoId: string | null): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!photoId) return;
    let made: string | null = null;
    let cancelled = false;
    getOfflinePhoto(collectionId, photoId)
      .then((blob) => {
        if (blob && !cancelled) {
          made = URL.createObjectURL(blob);
          setUrl(made);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [collectionId, photoId]);
  return url;
}
