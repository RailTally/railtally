// Show mode (roadmap 3.3, decided 2026-11-27): full screen, big and simple, for a train
// show with no signal. Always reads this device's offline copy (Prepare for show); with no
// copy yet and a connection, it fetches one for the session and suggests preparing.
// Three sections: Search (with an "already own it" banner), Wishlist (by priority, max
// prices) and Preorders (what's already coming).

import {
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
import { IconAlertTriangle, IconArrowLeft, IconPhoto, IconSearch } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router';
import { useOfflineCopy } from '../components/ShowPrepCard.tsx';
import { fuzzyDateLabel } from '../lib/items.ts';
import { CATEGORY_LABELS } from '../lib/labels.ts';
import { formatMoney } from '../lib/money.ts';
import { fetchShowSnapshot, getOfflinePhoto, type ShowItem } from '../lib/offline.ts';
import { ownedWarning, preorderItems, type ShowResult, searchShow, wishlistItems } from '../lib/show-search.ts';

type Section = 'search' | 'wishlist' | 'preorders';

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
  const items = snapshot?.items ?? [];
  const results = useMemo(() => searchShow(items, query), [items, query]);
  const wishlist = useMemo(() => wishlistItems(items), [items]);
  const preorders = useMemo(() => preorderItems(items), [items]);
  const withPhotos = !!copy.data?.withPhotos;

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
              <Title order={3}>Show mode</Title>
              <Text size="xs" c="dimmed">
                {copy.data
                  ? `Offline copy from ${new Date(copy.data.preparedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`
                  : live.data
                    ? 'Live copy (not saved on this device)'
                    : ''}
                {online ? '' : ' · offline'}
              </Text>
            </div>
            <Button
              component={Link}
              to={`/c/${collectionId}`}
              variant="default"
              size="md"
              leftSection={<IconArrowLeft size={18} />}
            >
              Exit
            </Button>
          </Group>
          <SegmentedControl
            fullWidth
            size="md"
            value={section}
            onChange={(v) => setSection(v as Section)}
            data={[
              { value: 'search', label: 'Search' },
              { value: 'wishlist', label: `Wishlist (${wishlist.length})` },
              { value: 'preorders', label: `Preorders (${preorders.length})` },
            ]}
          />
          {section === 'search' && (
            <TextInput
              size="xl"
              type="search"
              autoFocus
              placeholder="Name, maker, catalog # or road number"
              leftSection={<IconSearch size={22} />}
              value={query}
              onChange={(e) => setQuery(e.currentTarget.value)}
              enterKeyHint="search"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
            />
          )}
        </Stack>
      </Box>

      <Stack gap="sm" maw={760} mx="auto" p="md" pb={80}>
        {!snapshot ? (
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
            {section === 'search' && (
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
                  <ItemCard key={i.id} item={i} collectionId={collectionId} withPhotos={withPhotos} />
                ))
              ))}
            {section === 'preorders' &&
              (preorders.length === 0 ? (
                <Text c="dimmed">Nothing on preorder.</Text>
              ) : (
                preorders.map((i) => (
                  <ItemCard key={i.id} item={i} collectionId={collectionId} withPhotos={withPhotos} />
                ))
              ))}
          </>
        )}
      </Stack>
    </Box>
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
          color={warning.level === 'exact' ? 'red' : 'brass'}
          variant={warning.level === 'exact' ? 'filled' : 'light'}
          icon={<IconAlertTriangle size={22} />}
          title={warning.level === 'exact' ? 'You already have this exact one' : 'Already in your collection'}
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
}: {
  item: ShowItem;
  collectionId: string;
  withPhotos: boolean;
  exact?: boolean;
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
              {i.isSet ? `${s.label} set` : s.label}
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
