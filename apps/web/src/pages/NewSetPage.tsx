// New set (decided 2026-11-27): a starter set or any box mixing locomotives, cars, track
// and a power pack. One row per thing in the box. The contents are remembered on the set's
// product, so adding the same manufacturer + catalog number again fills them in. Track rows
// go to the Track page when the set is owned; the price is split by each row's cost share
// (a locomotive counts as 3 by default).

import {
  ActionIcon,
  Alert,
  Anchor,
  Button,
  Group,
  Loader,
  NumberInput,
  Paper,
  SegmentedControl,
  Select,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { IconInfoCircle, IconPlus, IconTrash } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { type FuzzyDate, FuzzyDateInput, type Money, MoneyInput } from '../components/inputs.tsx';
import { ReferenceSelect } from '../components/ReferenceSelect.tsx';
import { ApiError, api, inCollection } from '../lib/api.ts';
import { CATEGORY_LABELS, categoryOptions } from '../lib/labels.ts';
import { type Category, useSettings } from '../lib/queries.ts';

interface Row {
  key: number;
  category: Category;
  name: string;
  catalogNumber: string;
  roadNameId: string | null;
  roadNumber: string;
  quantity: number;
  costWeight: number;
}
interface SavedSet {
  id: string;
  name: string;
  contents: { childProductId: string; quantity: number; childName: string; childCategory: Category }[];
}

const ROAD_CATEGORIES: Category[] = ['locomotive', 'rolling_stock'];
const weightFor = (c: Category) => (c === 'locomotive' ? 3 : 1);
let nextKey = 1;
const newRow = (category: Category): Row => ({
  key: nextKey++,
  category,
  name: '',
  catalogNumber: '',
  roadNameId: null,
  roadNumber: '',
  quantity: category === 'track' ? 4 : 1,
  costWeight: weightFor(category),
});

export function NewSetPage() {
  const { collectionId = '' } = useParams();
  const settings = useSettings(collectionId);
  if (!settings.data) return <Loader />;
  return (
    <NewSetForm
      collectionId={collectionId}
      currency={settings.data.collection.baseCurrency}
      defaultScale={settings.data.settings['items.default_scale_id'] ?? null}
    />
  );
}

function NewSetForm({
  collectionId,
  currency,
  defaultScale,
}: {
  collectionId: string;
  currency: string;
  defaultScale: string | null;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [manufacturerId, setManufacturerId] = useState<string | null>(null);
  const [catalogNumber, setCatalogNumber] = useState('');
  const [name, setName] = useState('');
  const [scaleId, setScaleId] = useState<string | null>(defaultScale);
  const [status, setStatus] = useState<'owned' | 'preordered' | 'wishlist'>('owned');
  const [acquired, setAcquired] = useState<FuzzyDate | null>({
    on: new Date().toISOString().slice(0, 10),
    precision: 'day',
  });
  const [price, setPrice] = useState<Money | null>(null);
  const [rows, setRows] = useState<Row[]>([newRow('locomotive'), newRow('rolling_stock')]);
  const [saved, setSaved] = useState<SavedSet | null>(null);
  const [savedWeights, setSavedWeights] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Look for a saved set with this manufacturer and catalog number.
  useEffect(() => {
    const catalog = catalogNumber.trim();
    if (!manufacturerId || !catalog) {
      setSaved(null);
      return;
    }
    let stale = false;
    const timer = setTimeout(async () => {
      try {
        const found = await api<{ items: { id: string }[] }>(
          inCollection(
            collectionId,
            `/products?manufacturerId=${manufacturerId}&catalogNumber=${encodeURIComponent(catalog)}`,
          ),
        );
        for (const p of found.items) {
          const full = await api<SavedSet>(inCollection(collectionId, `/products/${p.id}`));
          if (stale) return;
          if (full.contents.length > 0) {
            setSaved(full);
            setSavedWeights(
              full.contents.filter((c) => c.childCategory !== 'track').map((c) => weightFor(c.childCategory)),
            );
            return;
          }
        }
        if (!stale) setSaved(null);
      } catch {
        if (!stale) setSaved(null);
      }
    }, 400);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [collectionId, manufacturerId, catalogNumber]);

  const update = (key: number, patch: Partial<Row>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const save = async () => {
    setError(null);
    if (!saved && !name.trim()) {
      setError('Give the set a name, for example "Amtrak starter set".');
      return;
    }
    const filled = rows.filter((r) => r.name.trim());
    if (!saved && filled.length === 0) {
      setError("List what's in the set.");
      return;
    }
    setBusy(true);
    try {
      const item = {
        status,
        acquired: status === 'owned' ? acquired : null,
        pricePaid: status === 'wishlist' ? null : price,
      };
      const body = saved
        ? { productId: saved.id, costWeights: savedWeights, item }
        : {
            product: { name: name.trim(), manufacturerId, catalogNumber: catalogNumber.trim() || null, scaleId },
            contents: filled.map((r) => ({
              category: r.category,
              name: r.name.trim(),
              catalogNumber: r.catalogNumber.trim() || null,
              roadNameId: ROAD_CATEGORIES.includes(r.category) ? r.roadNameId : null,
              roadNumber: ROAD_CATEGORIES.includes(r.category) ? r.roadNumber.trim() || null : null,
              quantity: r.quantity,
              ...(r.category === 'track' ? {} : { costWeight: r.costWeight }),
            })),
            item,
          };
      const res = await api<{ pack: { id: string } }>(inCollection(collectionId, '/items/sets'), {
        method: 'POST',
        body,
      });
      await queryClient.invalidateQueries({ queryKey: [collectionId] });
      navigate(`/c/${collectionId}/items/${res.pack.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save the set.');
    } finally {
      setBusy(false);
    }
  };

  const nonTrack = saved?.contents.filter((c) => c.childCategory !== 'track') ?? [];

  return (
    <Stack maw={900} gap="md" pb={96}>
      <div>
        <Title order={2}>New set</Title>
        <Text size="sm" c="dimmed">
          A starter set or any box with locomotives, cars, track or a power pack. Each thing inside becomes its own
          item; track goes to your{' '}
          <Anchor component={Link} to={`/c/${collectionId}/track`}>
            Track
          </Anchor>{' '}
          page.
        </Text>
      </div>

      <Paper withBorder p="md" radius="md">
        <Stack gap="sm">
          <Title order={4}>The set</Title>
          <Group grow align="flex-start">
            <ReferenceSelect
              collectionId={collectionId}
              kind="manufacturer"
              label="Manufacturer"
              mine
              value={manufacturerId}
              onChange={setManufacturerId}
            />
            <TextInput
              label="Catalog number"
              placeholder="106-0001"
              value={catalogNumber}
              onChange={(e) => setCatalogNumber(e.currentTarget.value)}
            />
          </Group>
          {saved ? (
            <Alert color="rtgreen" icon={<IconInfoCircle size={18} />}>
              Found your saved set <b>{saved.name}</b>; its contents are filled in below.
            </Alert>
          ) : (
            <Group grow align="flex-start">
              <TextInput
                label="Name"
                placeholder="Amtrak starter set"
                value={name}
                onChange={(e) => setName(e.currentTarget.value)}
              />
              <ReferenceSelect
                collectionId={collectionId}
                kind="scale"
                label="Scale"
                creatable={false}
                value={scaleId}
                onChange={setScaleId}
              />
            </Group>
          )}
        </Stack>
      </Paper>

      <Paper withBorder p="md" radius="md">
        <Stack gap="sm">
          <Title order={4}>Status and price</Title>
          <SegmentedControl
            data={[
              { value: 'owned', label: 'Owned' },
              { value: 'preordered', label: 'Preordered' },
              { value: 'wishlist', label: 'Wishlist' },
            ]}
            value={status}
            onChange={(v) => setStatus(v as typeof status)}
            style={{ alignSelf: 'flex-start' }}
          />
          <Group grow align="flex-start">
            {status === 'owned' && <FuzzyDateInput label="Acquired" value={acquired} onChange={setAcquired} />}
            {status !== 'wishlist' && (
              <MoneyInput
                label="Price paid for the set"
                description="Or add the set to an order later"
                currency={currency}
                value={price}
                onChange={setPrice}
              />
            )}
          </Group>
        </Stack>
      </Paper>

      <Paper withBorder p="md" radius="md">
        <Stack gap="sm">
          <div>
            <Title order={4}>What's in it</Title>
            <Text size="sm" c="dimmed">
              The price is split by cost share: a locomotive counts as 3 and everything else as 1 unless you change it.
              Track pieces don't take a share; they're added to your Track page{' '}
              {status === 'owned' ? 'now' : 'when the set is marked owned'}.
            </Text>
          </div>
          {saved ? (
            <Stack gap={6}>
              {saved.contents.map((c) => {
                const k = nonTrack.indexOf(c);
                return (
                  <Group key={c.childProductId} justify="space-between" wrap="nowrap">
                    <Text size="sm">
                      {c.quantity} × {c.childName}{' '}
                      <Text span size="xs" c="dimmed">
                        {CATEGORY_LABELS[c.childCategory]}
                      </Text>
                    </Text>
                    {c.childCategory === 'track' ? (
                      <Text size="xs" c="dimmed">
                        to Track page
                      </Text>
                    ) : (
                      <NumberInput
                        aria-label="Cost share"
                        w={90}
                        size="xs"
                        min={0}
                        value={savedWeights[k] ?? 1}
                        onChange={(v) => setSavedWeights((ws) => ws.map((w, i) => (i === k ? Number(v) || 0 : w)))}
                      />
                    )}
                  </Group>
                );
              })}
            </Stack>
          ) : (
            <>
              {rows.map((r) => (
                <Paper key={r.key} withBorder p="xs" radius="sm">
                  <Group align="flex-end" gap="xs" wrap="wrap">
                    <Select
                      label="Type"
                      w={150}
                      data={categoryOptions()}
                      value={r.category}
                      allowDeselect={false}
                      onChange={(v) => {
                        const category = (v ?? 'rolling_stock') as Category;
                        update(r.key, { category, costWeight: weightFor(category) });
                      }}
                    />
                    <TextInput
                      label="Name"
                      placeholder={
                        r.category === 'locomotive'
                          ? 'P42 Genesis'
                          : r.category === 'track'
                            ? 'Curve R282-45°'
                            : r.category === 'electronics'
                              ? 'Power pack'
                              : 'Amfleet coach'
                      }
                      style={{ flex: '1 1 180px' }}
                      value={r.name}
                      onChange={(e) => update(r.key, { name: e.currentTarget.value })}
                    />
                    <TextInput
                      label="Catalog #"
                      w={110}
                      value={r.catalogNumber}
                      onChange={(e) => update(r.key, { catalogNumber: e.currentTarget.value })}
                    />
                    {ROAD_CATEGORIES.includes(r.category) && (
                      <>
                        <ReferenceSelect
                          collectionId={collectionId}
                          kind="road_name"
                          label="Road name"
                          mine
                          style={{ flex: '1 1 160px' }}
                          value={r.roadNameId}
                          onChange={(v) => update(r.key, { roadNameId: v })}
                        />
                        <TextInput
                          label="Road #"
                          w={90}
                          value={r.roadNumber}
                          onChange={(e) => update(r.key, { roadNumber: e.currentTarget.value })}
                        />
                      </>
                    )}
                    <NumberInput
                      label={r.category === 'track' ? 'Pieces' : 'How many'}
                      w={90}
                      min={1}
                      max={500}
                      value={r.quantity}
                      onChange={(v) => update(r.key, { quantity: Math.max(1, Number(v) || 1) })}
                    />
                    {r.category !== 'track' && (
                      <NumberInput
                        label="Cost share"
                        w={90}
                        min={0}
                        value={r.costWeight}
                        onChange={(v) => update(r.key, { costWeight: Math.max(0, Number(v) || 0) })}
                      />
                    )}
                    <ActionIcon
                      variant="subtle"
                      color="red"
                      mb={4}
                      aria-label="Remove row"
                      onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}
                    >
                      <IconTrash size={16} />
                    </ActionIcon>
                  </Group>
                </Paper>
              ))}
              <Group gap="xs">
                {(['locomotive', 'rolling_stock', 'track', 'electronics'] as Category[]).map((c) => (
                  <Button
                    key={c}
                    size="xs"
                    variant="light"
                    leftSection={<IconPlus size={14} />}
                    onClick={() => setRows((rs) => [...rs, newRow(c)])}
                  >
                    {c === 'electronics' ? 'Power pack / other' : CATEGORY_LABELS[c]}
                  </Button>
                ))}
              </Group>
            </>
          )}
        </Stack>
      </Paper>

      {error && (
        <Text c="red" size="sm">
          {error}
        </Text>
      )}
      <Group justify="flex-end">
        <Button variant="default" component={Link} to={`/c/${collectionId}/items`}>
          Cancel
        </Button>
        <Button loading={busy} onClick={save}>
          Save set
        </Button>
      </Group>
    </Stack>
  );
}
