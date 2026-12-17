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
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { BarcodeScanner } from '../components/BarcodeScanner.tsx';
import { Loading } from '../components/Loading.tsx';
import { useOfflineCopy } from '../components/ShowPrepCard.tsx';
import {
  BoughtItModal,
  outboxAsItems,
  outboxKey,
  PurchasesList,
  QuickAddModal,
  useOutbox,
} from '../components/ShowPurchases.tsx';
import { api, inCollection } from '../lib/api.ts';
import { useAuthStatus } from '../lib/auth.ts';
import { type CollectionPrefixRule, guessBarcode } from '../lib/barcode-guess.ts';
import { fuzzyDateLabel } from '../lib/items.ts';
import { CATEGORY_LABELS, STATUS_LABELS } from '../lib/labels.ts';
import { formatMoney } from '../lib/money.ts';
import { fetchShowSnapshot, getOfflinePhoto, pruneCleared, type ShowItem } from '../lib/offline.ts';
import { usePageTitle } from '../lib/page-title.ts';
import { type Category, useSettings } from '../lib/queries.ts';
import { ownedWarning, type ShowResult, scanShow, searchShow, wishlistItems } from '../lib/show-search.ts';

type Section = 'search' | 'wishlist' | 'bought';

/** A community catalog product for a scanned barcode, as the purchase form takes it. */
type CatalogFill = { name: string; maker: string; catalogNumber: string; category: Category };
interface CatalogBarcodeHit {
  id: string;
  name: string;
  catalogNumber: string | null;
  manufacturerName: string | null;
  category: Category;
}

export function ShowModePage() {
  const { collectionId = '' } = useParams();
  const { t } = useTranslation('show');
  usePageTitle(t('mode.title'));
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
  const [addFill, setAddFill] = useState<CatalogFill | null>(null);
  const [buying, setBuying] = useState<ShowItem | null>(null);
  // Purchases typed today count in search too, so buying a second one warns.
  const inCopy = useMemo(
    () => ({ ids: new Set((snapshot?.items ?? []).map((i) => i.id)), generatedAt: snapshot?.generatedAt ?? null }),
    [snapshot],
  );
  const items = useMemo(
    () => [...(snapshot?.items ?? []), ...outboxAsItems(outbox.entries, inCopy)],
    [snapshot, outbox.entries, inCopy],
  );
  // Purchases cleared from the list go for good once the copy has them.
  const queryClient = useQueryClient();
  const userId = useAuthStatus().data?.user?.id ?? null;
  useEffect(() => {
    if (!snapshot) return;
    void pruneCleared(collectionId, userId, inCopy).then((n) => {
      if (n) void queryClient.invalidateQueries({ queryKey: outboxKey(collectionId) });
    });
  }, [snapshot, inCopy, collectionId, userId, queryClient]);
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
                {t('mode.title')}
              </Title>
              <Text size="xs" c="dimmed">
                {copy.data
                  ? t('mode.offlineFrom', {
                      when: new Date(copy.data.preparedAt).toLocaleString(undefined, {
                        month: 'short',
                        day: 'numeric',
                        hour: 'numeric',
                        minute: '2-digit',
                      }),
                    })
                  : live.data
                    ? t('mode.live')
                    : ''}
                {online ? '' : t('mode.offline')}
              </Text>
            </div>
            <Group gap="xs" wrap="nowrap">
              <Button size="md" leftSection={<IconPlus size={18} />} onClick={() => setAdding(true)}>
                {t('mode.addPurchase')}
              </Button>
              <Button
                component={Link}
                to={`/c/${collectionId}`}
                variant="default"
                size="md"
                px="sm"
                aria-label={t('mode.exit')}
              >
                <IconArrowLeft size={18} />
              </Button>
            </Group>
          </Group>
          <SegmentedControl
            aria-label={t('mode.sectionLabel')}
            fullWidth
            size="md"
            value={section}
            onChange={(v) => setSection(v as Section)}
            data={[
              { value: 'search', label: t('mode.search') },
              { value: 'wishlist', label: t('mode.wishlist', { count: wishlist.length }) },
              {
                value: 'bought',
                label: outbox.waiting
                  ? t('mode.boughtWaiting', { count: outbox.waiting })
                  : t('mode.bought', { count: outbox.entries.length }),
              },
            ]}
          />
          {section === 'search' && (
            <TextInput
              size="xl"
              type="search"
              autoFocus
              placeholder={t('mode.searchPlaceholder')}
              aria-label={t('mode.searchPlaceholder')}
              leftSection={<IconSearch size={22} />}
              rightSectionWidth={56}
              rightSection={
                <ActionIcon
                  size="xl"
                  variant="light"
                  aria-label={t('mode.scanBarcode')}
                  onClick={() => setScanning(true)}
                >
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
          <PurchasesList collectionId={collectionId} entries={outbox.entries} inCopy={inCopy} onSync={outbox.sync} />
        ) : !snapshot ? (
          copy.isLoading || live.isLoading ? (
            <Loading />
          ) : (
            <Alert color="brass" icon={<IconAlertTriangle size={18} />}>
              {t('mode.noCopy')}
            </Alert>
          )
        ) : (
          <>
            {!copy.data && (
              <Alert color="brass" variant="light" icon={<IconAlertTriangle size={18} />}>
                {t('mode.notSaved')}
              </Alert>
            )}
            {section === 'search' && scanned && (
              <ScanResult
                code={scanned}
                results={scanShow(items, scanned)}
                collectionId={collectionId}
                withPhotos={withPhotos}
                prefixRules={snapshot.barcodePrefixes}
                onAdd={(fill) => {
                  setAddBarcode(scanned);
                  setAddFill(fill ?? null);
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
                <Text c="dimmed">{t('mode.wishlistEmpty')}</Text>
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
        initialFill={addFill}
        prefixRules={snapshot?.barcodePrefixes}
        onClose={() => {
          setAdding(false);
          setAddBarcode(null);
          setAddFill(null);
        }}
      />
      <BarcodeScanner
        opened={scanning}
        title={t('mode.scanBox')}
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
  prefixRules,
  onAdd,
}: {
  code: string;
  results: ShowResult[];
  collectionId: string;
  withPhotos: boolean;
  prefixRules: CollectionPrefixRule[] | undefined;
  onAdd: (fill?: CatalogFill) => void;
}) {
  const { t } = useTranslation('show');
  const warning = ownedWarning(results);
  const { online } = useNetwork();
  const settings = useSettings(collectionId);
  // Not in the collection: ask the community catalog too, when it's on and there's signal
  // (docs/community-catalog.md §7.3). A catalog that doesn't answer just shows nothing.
  const catalog = useQuery({
    queryKey: [collectionId, 'catalog-barcode', code],
    queryFn: () =>
      api<{ items: CatalogBarcodeHit[] }>(
        inCollection(collectionId, `/catalog/search?barcode=${encodeURIComponent(code)}`),
      ),
    // A code with letters is a maker's code, not a barcode: the catalog has nothing keyed on it.
    enabled: results.length === 0 && online && !!settings.data?.install.catalogLookup && !/\p{L}/u.test(code),
    retry: false,
    staleTime: 5 * 60_000,
  });
  const hits = (catalog.data?.items ?? []).slice(0, 3);
  // Nobody has this code: the maker its prefix suggests (from the offline copy's rules).
  const guess = hits.length === 0 ? guessBarcode(code, prefixRules) : null;
  return (
    <>
      <Text size="sm" c="dimmed">
        {t('mode.barcode', { code })}
      </Text>
      {results.length === 0 ? (
        <Paper withBorder p="md" radius="md" bg="var(--mantine-color-rtgreen-light)">
          <Text size="lg" fw={600}>
            {t('mode.notInCollection')}
          </Text>
          <Text size="sm" mb="sm">
            {t('mode.noBarcodeMatch')}
          </Text>
          {hits.length > 0 && (
            <Stack gap={6} mb="sm">
              <Text size="sm" fw={600}>
                {t('mode.inCatalog')}
              </Text>
              {hits.map((h) => (
                <Group key={h.id} justify="space-between" wrap="nowrap" gap="xs">
                  <Text size="sm">
                    {[h.name, h.manufacturerName, h.catalogNumber && t('mode.catalog', { number: h.catalogNumber })]
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                  <Button
                    size="xs"
                    variant="light"
                    onClick={() =>
                      onAdd({
                        name: h.name,
                        maker: h.manufacturerName ?? '',
                        catalogNumber: h.catalogNumber ?? '',
                        category: h.category,
                      })
                    }
                  >
                    {t('mode.addThisOne')}
                  </Button>
                </Group>
              ))}
            </Stack>
          )}
          {guess && (
            <Text size="sm" mb="sm">
              {guess.productNumber
                ? t('mode.guessWithNumber', { maker: guess.manufacturerName, number: guess.productNumber })
                : t('mode.guess', { maker: guess.manufacturerName })}
            </Text>
          )}
          <Button leftSection={<IconPlus size={16} />} onClick={() => onAdd()}>
            {t('mode.addWithBarcode')}
          </Button>
        </Paper>
      ) : (
        <>
          {warning && (
            <Alert
              color={warning.holding === 'owned' ? 'red' : 'orange'}
              variant="light"
              icon={<IconAlertTriangle size={22} />}
              title={warning.holding === 'owned' ? t('mode.boxOwned') : t('mode.boxPreordered')}
              styles={{ title: { fontSize: 'var(--mantine-font-size-lg)' } }}
            >
              {[
                warning.owned && t('mode.countOwned', { count: warning.owned }),
                warning.preordered && t('mode.countPreordered', { count: warning.preordered }),
                warning.wishlist && t('mode.countWishlist', { count: warning.wishlist }),
              ]
                .filter(Boolean)
                .join(' · ')}
            </Alert>
          )}
          <Alert color="gray" variant="light" icon={<IconInfoCircle size={18} />} py={6}>
            <Text size="sm">{t('mode.swapped')}</Text>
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
  const { t } = useTranslation('show');
  if (!query.trim()) {
    return (
      <Text c="dimmed" size="lg">
        {t('mode.typeToSearch', { count: total })}
      </Text>
    );
  }
  if (results.length === 0) {
    return (
      <Paper withBorder p="md" radius="md" bg="var(--mantine-color-rtgreen-light)">
        <Text size="lg" fw={600}>
          {t('mode.nothing', { query })}
        </Text>
        <Text size="sm">{t('mode.dontHave')}</Text>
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
          title={t(BANNER_TITLES[warning.level][warning.holding])}
          styles={{ title: { fontSize: 'var(--mantine-font-size-lg)' } }}
        >
          {[
            warning.owned && t('mode.countOwned', { count: warning.owned }),
            warning.preordered && t('mode.countPreordered', { count: warning.preordered }),
            warning.wishlist && t('mode.countWishlist', { count: warning.wishlist }),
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
  exact: { owned: 'mode.banner.exactOwned', preordered: 'mode.banner.exactPreordered' },
  similar: { owned: 'mode.banner.similarOwned', preordered: 'mode.banner.similarPreordered' },
} as const;

const STATUS_COLOR = { owned: 'red', preordered: 'brass', wishlist: 'rtgreen' } as const;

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
  const { t } = useTranslation('show');
  const photo = useOfflinePhotoUrl(collectionId, withPhotos ? i.photoId : null);
  const s = { label: STATUS_LABELS[i.status], color: STATUS_COLOR[i.status] };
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
              <Image src={photo} w={72} h={54} radius="sm" fit="cover" alt="" loading="lazy" />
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
              {i.boughtToday
                ? t('mode.boughtToday')
                : bought
                  ? t('mode.boughtBadge')
                  : i.isSet
                    ? t('mode.setBadge', { status: s.label })
                    : s.label}
            </Badge>
          </Group>
          <Text size="sm">
            {[
              i.manufacturer,
              i.catalogNumber && t('mode.catalog', { number: i.catalogNumber }),
              i.scale,
              CATEGORY_LABELS[i.category],
            ]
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
                <Trans
                  t={t}
                  i18nKey="mode.payUpTo"
                  values={{ amount: formatMoney(i.wishlistMaxPriceMinor, i.wishlistCurrency ?? 'USD') }}
                  components={{ b: <b /> }}
                />
              ) : (
                t('mode.noMax')
              )}
              {i.wishlistPriority ? t('mode.priority', { level: i.wishlistPriority }) : ''}
            </Text>
          )}
          {i.status === 'owned' && i.forSale && (
            <Stack gap={0}>
              <Text size="sm">
                {i.askingPriceMinor != null ? (
                  <Trans
                    t={t}
                    i18nKey="mode.asking"
                    values={{ amount: formatMoney(i.askingPriceMinor, i.askingCurrency ?? 'USD') }}
                    components={{ b: <b /> }}
                  />
                ) : (
                  t('mode.forSaleNoPrice')
                )}
              </Text>
              {i.saleNote && (
                <Text size="sm" fs="italic">
                  {i.saleNote}
                </Text>
              )}
            </Stack>
          )}
          {i.status === 'preordered' && (
            <Text size="sm">
              {t('mode.expected', { date: i.etaOn ? fuzzyDateLabel(i.etaOn, i.etaPrecision) : t('mode.dateUnknown') })}
            </Text>
          )}
          {onBought && !bought && (
            <Button size="sm" variant="light" mt={4} onClick={onBought} style={{ alignSelf: 'flex-start' }}>
              {t('mode.boughtIt')}
            </Button>
          )}
          {bought && (
            <Text size="xs" c="dimmed">
              {bought === 'synced' ? t('mode.synced') : t('mode.markedBought')}
            </Text>
          )}
          {i.partOfSetId && (
            <Text size="xs" c="dimmed">
              {t('mode.partOfSet')}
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
