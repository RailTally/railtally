// Add / edit an item (roadmap 1.18). One form (decided 2026-11-24): "What is it?" describes
// the catalog product behind the item, "Your copy" is the item itself, then the sections for
// its category. Sections on one page, no tabs.
//
// Saving a new item: if a maker or catalog number is given, a product is reused (when one
// matches and the user picks it) or created; otherwise the name goes on the item alone.
// Editing sends only the fields that changed, with the version it loaded.

import {
  Alert,
  Anchor,
  Button,
  Checkbox,
  Divider,
  Group,
  Loader,
  NumberInput,
  Paper,
  Select,
  SimpleGrid,
  Stack,
  Text,
  Textarea,
  TextInput,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { CarTypePicker } from '../components/CarTypePicker.tsx';
import { OwnerSelect, useItemOwners } from '../components/ItemOwners.tsx';
import { ConditionSelect, type FuzzyDate, FuzzyDateInput, type Money, MoneyInput } from '../components/inputs.tsx';
import { ReferenceMultiSelect, ReferenceSelect } from '../components/ReferenceSelect.tsx';
import { ApiError, api, inCollection } from '../lib/api.ts';
import {
  DETAILS_FOR_CATEGORY,
  type ItemPurchase,
  type ItemView,
  LABELS,
  options,
  type ProductView,
  ROAD_EDITABLE,
} from '../lib/items.ts';
import { categoryOptions, STATUS_LABELS } from '../lib/labels.ts';
import { formatMoney } from '../lib/money.ts';
import { type Category, type Status, useReferenceList, useSettings } from '../lib/queries.ts';
import { useUnits } from '../lib/units.ts';

interface ProductFields {
  category: Category;
  manufacturerId: string | null;
  productLineId: string | null;
  catalogNumber: string;
  productName: string;
  scaleId: string | null;
  trackSystemId: string | null;
  factoryRoadNameId: string | null;
  factoryRoadNumber: string;
  factoryReportingMark: string;
}

interface ItemFields {
  name: string;
  status: Status;
  trackingMode: 'unit' | 'lot';
  currentRoadNameId: string | null;
  currentRoadNumber: string;
  currentReportingMark: string;
  conditionGrade: number | null;
  conditionNote: string;
  boxConditionGrade: number | null;
  packagingTypeId: string | null;
  locationId: string | null;
  ownerMemberId: string | null;
  serialNumber: string;
  acquired: FuzzyDate | null;
  acquisitionType: string;
  costStatus: string;
  estimatedCost: Money | null;
  forSale: boolean;
  askingPrice: Money | null;
  wishlistMaxPrice: Money | null;
  wishlistPriority: number | null;
  eta: FuzzyDate | null;
  tagIds: string[];
  notes: string;
}

type Details = Record<'equipment' | 'locomotive' | 'structure' | 'electronics', Record<string, unknown>>;

const money = (minor: number | null, currency: string | null): Money | null =>
  minor == null || !currency ? null : { amountMinor: minor, currency };
const fuzzy = (on: string | null, precision: FuzzyDate['precision'] | null): FuzzyDate | null =>
  on && precision ? { on, precision } : null;
const blankToNull = (s: string) => (s.trim() === '' ? null : s.trim());

function productFieldsFrom(p: ProductView | null, item: ItemView | null, defaultScale: string | null): ProductFields {
  return {
    category: p?.category ?? item?.category ?? 'rolling_stock',
    manufacturerId: p?.manufacturerId ?? null,
    productLineId: p?.productLineId ?? null,
    catalogNumber: p?.catalogNumberRaw ?? '',
    productName: p?.name ?? (item && !p ? (item.name ?? '') : ''),
    scaleId: p ? p.scaleId : defaultScale,
    trackSystemId: p?.trackSystemId ?? null,
    factoryRoadNameId: p?.factoryRoadNameId ?? null,
    factoryRoadNumber: p?.factoryRoadNumber ?? '',
    factoryReportingMark: p?.factoryReportingMark ?? '',
  };
}

function itemFieldsFrom(i: ItemView | null, hasProduct: boolean): ItemFields {
  return {
    name: hasProduct ? (i?.name ?? '') : '',
    status: i?.status ?? 'owned',
    trackingMode: i?.trackingMode ?? 'unit',
    currentRoadNameId: i?.currentRoadNameId ?? null,
    currentRoadNumber: i?.currentRoadNumber ?? '',
    currentReportingMark: i?.currentReportingMark ?? '',
    conditionGrade: i?.conditionGrade ?? null,
    conditionNote: i?.conditionNote ?? '',
    boxConditionGrade: i?.boxConditionGrade ?? null,
    packagingTypeId: i?.packagingTypeId ?? null,
    locationId: i?.locationId ?? null,
    ownerMemberId: i?.ownerMemberId ?? null,
    serialNumber: i?.serialNumber ?? '',
    acquired: fuzzy(i?.acquiredOn ?? null, i?.acquiredPrecision ?? null),
    acquisitionType: i?.acquisitionType ?? 'purchase',
    costStatus: i?.costStatus ?? 'unknown',
    estimatedCost: money(i?.estimatedCostMinor ?? null, i?.estimatedCostCurrency ?? null),
    forSale: i?.forSale ?? false,
    askingPrice: money(i?.askingPriceMinor ?? null, i?.askingCurrency ?? null),
    wishlistMaxPrice: money(i?.wishlistMaxPriceMinor ?? null, i?.wishlistCurrency ?? null),
    wishlistPriority: i?.wishlistPriority ?? null,
    eta: fuzzy(i?.etaOn ?? null, i?.etaPrecision ?? null),
    tagIds: i?.tagIds ?? [],
    notes: i?.notes ?? '',
  };
}

function detailsFrom(i: ItemView | null): Details {
  const strip = (d: Record<string, unknown> | null) => {
    if (!d) return {};
    const { itemId: _ignored, ...rest } = d;
    return rest;
  };
  return {
    equipment: strip(i?.equipment ?? null),
    locomotive: strip(i?.locomotive ?? null),
    structure: strip(i?.structure ?? null),
    electronics: strip(i?.electronics ?? null),
  };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Item fields a preorder doesn't have yet (hidden on the form while the status is Preordered). */
const PREORDER_HIDDEN: (keyof ItemFields)[] = [
  'conditionGrade',
  'boxConditionGrade',
  'packagingTypeId',
  'locationId',
  'acquired',
  'acquisitionType',
  'costStatus',
  'estimatedCost',
  'serialNumber',
  'forSale',
  'askingPrice',
  'conditionNote',
];

export function ItemFormPage() {
  const { collectionId = '', itemId } = useParams();
  const [search] = useSearchParams();
  const editing = Boolean(itemId);
  const settings = useSettings(collectionId);
  const item = useQuery({
    queryKey: [collectionId, 'item', itemId],
    queryFn: () => api<ItemView>(inCollection(collectionId, `/items/${itemId}`)),
    enabled: editing,
  });
  const product = useQuery({
    queryKey: [collectionId, 'product', item.data?.productId],
    queryFn: () => api<ProductView>(inCollection(collectionId, `/products/${item.data?.productId}`)),
    enabled: Boolean(item.data?.productId),
  });

  const purchase = useQuery({
    queryKey: [collectionId, 'item', itemId, 'purchase'],
    queryFn: async () =>
      (await api<{ purchase: ItemPurchase | null }>(inCollection(collectionId, `/items/${itemId}/purchase`))).purchase,
    enabled: editing,
  });

  const ready =
    settings.data && (!editing || (item.data && purchase.isSuccess && (!item.data.productId || product.data)));
  if (item.isError) return <Text c="red">{item.error.message}</Text>;
  if (!ready) return <Loader />;
  return (
    <ItemForm
      key={`${itemId ?? 'new'}-${item.data?.version ?? 0}-${purchase.data?.lineTotalMinor ?? ''}`}
      collectionId={collectionId}
      item={item.data ?? null}
      purchase={purchase.data ?? null}
      product={product.data ?? null}
      currency={settings.data.collection.baseCurrency}
      conditionScale={settings.data.settings['display.condition_scale']}
      defaultScale={settings.data.settings['items.default_scale_id']}
      defaultCategory={
        categoryOptions().some((o) => o.value === search.get('category')) ? (search.get('category') as Category) : null
      }
    />
  );
}

function ItemForm(props: {
  collectionId: string;
  item: ItemView | null;
  purchase: ItemPurchase | null;
  product: ProductView | null;
  currency: string;
  conditionScale: 'plain' | 'collector';
  defaultScale: string | null;
  defaultCategory: Category | null;
}) {
  const { collectionId, item, product, currency, conditionScale } = props;
  const settings = useSettings(collectionId);
  const units = useUnits(collectionId);
  const owners = useItemOwners(collectionId);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const initialP = useMemo(
    () => ({
      ...productFieldsFrom(product, item, props.defaultScale),
      ...(!item && props.defaultCategory ? { category: props.defaultCategory } : {}),
    }),
    [product, item, props.defaultScale, props.defaultCategory],
  );
  const initialI = useMemo(() => itemFieldsFrom(item, Boolean(product)), [item, product]);
  const initialD = useMemo(() => detailsFrom(item), [item]);
  const [p, setP] = useState(initialP);
  const [f, setF] = useState(initialI);
  const [d, setD] = useState(initialD);
  const [linked, setLinked] = useState<ProductView | null>(product);
  const purchase = props.purchase;
  const priceCurrency = purchase?.currency ?? item?.pricePaidCurrency ?? currency;
  const initialPrice: Money | null = purchase
    ? { amountMinor: purchase.lineTotalMinor, currency: purchase.currency }
    : item?.pricePaidMinor != null && item.pricePaidCurrency
      ? { amountMinor: item.pricePaidMinor, currency: item.pricePaidCurrency }
      : null;
  const [price, setPrice] = useState<Money | null>(initialPrice);
  const priceChanged = !same(price?.amountMinor ?? null, initialPrice?.amountMinor ?? null);
  const inPack = Boolean(item?.partOfItemId);
  // A preorder hasn't arrived: no condition, box, location, acquired date, price or serial yet
  // (decided 2026-11-27). Those fields are hidden and left at their defaults until it's owned;
  // what it costs lives on its order.
  const preorder = f.status === 'preordered';
  const savePrice = async (id: string) => {
    if (preorder || f.costStatus !== 'paid' || !priceChanged || inPack) return;
    await api(inCollection(collectionId, `/items/${id}/price`), { method: 'PUT', body: price });
  };
  const itemsPath = `/c/${collectionId}/items`;
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const tags = useReferenceList(collectionId, 'tag');
  const trackSystems = useReferenceList(collectionId, 'track_system');
  const roadNames = useReferenceList(collectionId, 'road_name');
  const roadMarkOf = (id: string | null) =>
    (roadNames.data?.find((r) => r.id === id)?.reportingMark as string | null | undefined) ?? null;

  const setPf = <K extends keyof ProductFields>(k: K, v: ProductFields[K]) => setP((s) => ({ ...s, [k]: v }));
  const setIf = <K extends keyof ItemFields>(k: K, v: ItemFields[K]) => setF((s) => ({ ...s, [k]: v }));
  const setDf = (section: keyof Details, k: string, v: unknown) =>
    setD((s) => ({ ...s, [section]: { ...s[section], [k]: v } }));

  const category = p.category;
  const sections = DETAILS_FOR_CATEGORY[category];
  const productLocked = !item && linked !== null;
  const roadEditable = !item || ROAD_EDITABLE.includes(item.status);

  // Track defaults to being counted in pieces.
  useEffect(() => {
    if (!item) setF((s) => ({ ...s, trackingMode: category === 'track' ? 'lot' : 'unit' }));
  }, [category, item]);

  // New item: offer an existing product with the same maker + catalog number.
  const match = useQuery({
    queryKey: [collectionId, 'product-match', p.manufacturerId, p.catalogNumber.trim()],
    queryFn: async () =>
      (
        await api<{ items: ProductView[] }>(
          inCollection(
            collectionId,
            `/products?manufacturerId=${p.manufacturerId}&catalogNumber=${encodeURIComponent(p.catalogNumber.trim())}`,
          ),
        )
      ).items,
    enabled: !item && !linked && Boolean(p.manufacturerId) && p.catalogNumber.trim().length >= 2,
  });

  const pickProduct = (prod: ProductView) => {
    setLinked(prod);
    setP(productFieldsFrom(prod, null, null));
  };

  const fail = (err: unknown) => {
    if (err instanceof ApiError) {
      setErrors(Object.fromEntries(Object.entries(err.fields).map(([k, v]) => [k, v[0] ?? 'invalid'])));
      notifications.show({ color: 'red', message: err.message });
    } else {
      notifications.show({ color: 'red', message: 'Could not save. Check your connection.' });
    }
  };

  const productBody = () => ({
    category: p.category,
    name: p.productName.trim() || f.name.trim(),
    manufacturerId: p.manufacturerId,
    productLineId: p.productLineId,
    catalogNumber: blankToNull(p.catalogNumber),
    scaleId: p.scaleId,
    trackSystemId: p.category === 'track' ? p.trackSystemId : null,
    factoryRoadNameId: p.factoryRoadNameId,
    factoryRoadNumber: blankToNull(p.factoryRoadNumber),
    factoryReportingMark: blankToNull(p.factoryReportingMark.toUpperCase()),
  });

  const itemBody = (only?: (k: keyof ItemFields) => boolean) => {
    const all: Record<string, unknown> = {
      name: blankToNull(f.name),
      conditionGrade: f.conditionGrade,
      conditionNote: blankToNull(f.conditionNote),
      boxConditionGrade: f.boxConditionGrade,
      packagingTypeId: f.packagingTypeId,
      locationId: f.locationId,
      ownerMemberId: f.ownerMemberId,
      serialNumber: blankToNull(f.serialNumber),
      acquired: f.acquired,
      acquisitionType: f.acquisitionType,
      costStatus: f.costStatus,
      estimatedCost: f.costStatus === 'estimated' ? f.estimatedCost : null,
      forSale: f.forSale,
      askingPrice: f.forSale ? f.askingPrice : null,
      wishlistMaxPrice: f.wishlistMaxPrice,
      wishlistPriority: f.wishlistPriority,
      eta: f.eta,
      tagIds: f.tagIds,
      notes: blankToNull(f.notes),
    };
    if (roadEditable && item) {
      all.currentRoadNameId = f.currentRoadNameId;
      all.currentRoadNumber = blankToNull(f.currentRoadNumber);
      all.currentReportingMark = blankToNull(f.currentReportingMark.toUpperCase());
    }
    if (!only) return all;
    return Object.fromEntries(Object.entries(all).filter(([k]) => only(k as keyof ItemFields)));
  };

  const detailBody = (changedOnly: boolean) => {
    const out: Record<string, Record<string, unknown>> = {};
    for (const s of sections) {
      const entries = Object.entries(d[s]).filter(([k, v]) => !changedOnly || !same(v, initialD[s][k]));
      if (entries.length) out[s] = Object.fromEntries(entries);
    }
    return out;
  };

  const save = async () => {
    setErrors({});
    const hasProductInfo = Boolean(p.manufacturerId || p.catalogNumber.trim());
    if (!item && !hasProductInfo && !p.productName.trim() && !f.name.trim()) {
      setErrors({ productName: 'Give it a name, or a maker and catalog number' });
      return;
    }
    setBusy(true);
    try {
      if (!item) {
        let productId = linked?.id ?? null;
        if (!productId && hasProductInfo) {
          productId = (
            await api<{ product: ProductView }>(inCollection(collectionId, '/products'), {
              method: 'POST',
              body: productBody(),
            })
          ).product.id;
        }
        const created = await api<ItemView>(inCollection(collectionId, '/items'), {
          method: 'POST',
          body: {
            // A new preorder doesn't send the fields it hides (anything typed before switching).
            ...itemBody(preorder ? (k) => !PREORDER_HIDDEN.includes(k) : undefined),
            ...(productId ? { productId } : { category, name: blankToNull(f.name) ?? blankToNull(p.productName) }),
            status: f.status,
            trackingMode: f.trackingMode,
            ...detailBody(false),
          },
        });
        await savePrice(created.id);
        await queryClient.invalidateQueries({ queryKey: [collectionId, 'items'] });
        notifications.show({ message: 'Item added' });
        navigate(`${itemsPath}/${created.id}`);
        return;
      }

      // Editing: the catalog entry first (if it changed), then the item.
      let productId = item.productId;
      if (product) {
        const body = productBody();
        const prev: Record<string, unknown> = {
          category: product.category,
          name: product.name,
          manufacturerId: product.manufacturerId,
          productLineId: product.productLineId,
          catalogNumber: product.catalogNumberRaw,
          scaleId: product.scaleId,
          trackSystemId: product.trackSystemId,
          factoryRoadNameId: product.factoryRoadNameId,
          factoryRoadNumber: product.factoryRoadNumber,
          factoryReportingMark: product.factoryReportingMark,
        };
        const changed = Object.fromEntries(Object.entries(body).filter(([k, v]) => !same(v, prev[k])));
        delete changed.category; // an item's category can't change
        if (Object.keys(changed).length) {
          await api(inCollection(collectionId, `/products/${product.id}`), {
            method: 'PATCH',
            body: { version: product.version, ...changed },
          });
        }
      } else if (hasProductInfo) {
        productId = (
          await api<{ product: ProductView }>(inCollection(collectionId, '/products'), {
            method: 'POST',
            body: { ...productBody(), category: item.category },
          })
        ).product.id;
      }
      const changedItem = itemBody((k) => !same(f[k], initialI[k]));
      if (!product && !hasProductInfo && !same(p.productName, initialP.productName)) {
        changedItem.name = blankToNull(p.productName);
      }
      const patch = {
        ...changedItem,
        ...(productId !== item.productId ? { productId } : {}),
        ...detailBody(true),
      };
      if (Object.keys(patch).length) {
        await api(inCollection(collectionId, `/items/${item.id}`), {
          method: 'PATCH',
          body: { version: item.version, ...patch },
        });
      }
      // After the item's own changes: a price kept on the item bumps its version.
      await savePrice(item.id);
      await queryClient.invalidateQueries({ queryKey: [collectionId] });
      notifications.show({ message: 'Saved' });
      navigate(`${itemsPath}/${item.id}`);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  const ref = (kind: string, label: string, value: string | null, onChange: (v: string | null) => void, extra = {}) => (
    <ReferenceSelect
      collectionId={collectionId}
      kind={kind}
      label={label}
      value={value}
      onChange={onChange}
      error={errors[label]}
      {...extra}
    />
  );

  return (
    <Stack maw={860} gap="md" pb="xl">
      <Group justify="space-between">
        <Title order={2}>{item ? 'Edit item' : 'Add item'}</Title>
        <Anchor component={Link} to={item ? `${itemsPath}/${item.id}` : itemsPath} size="sm">
          Cancel
        </Anchor>
      </Group>

      <Section
        title="What is it?"
        hint={item && product ? 'This is the catalog entry; changes apply to every item that uses it.' : undefined}
      >
        {!item && match.data && match.data.length > 0 && (
          <Alert color="brass" title="Already in your catalog">
            <Stack gap={6}>
              {match.data.map((m) => (
                <Group key={m.id} justify="space-between">
                  <Text size="sm">{m.name}</Text>
                  <Button size="xs" variant="light" onClick={() => pickProduct(m)}>
                    Use this
                  </Button>
                </Group>
              ))}
            </Stack>
          </Alert>
        )}
        {productLocked && (
          <Alert color="rtgreen">
            <Group justify="space-between">
              <Text size="sm">Using the catalog entry "{linked?.name}".</Text>
              <Button size="xs" variant="subtle" onClick={() => setLinked(null)}>
                Don't use it
              </Button>
            </Group>
          </Alert>
        )}
        <fieldset disabled={productLocked} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
            <Select
              label="Category"
              data={categoryOptions()}
              value={category}
              onChange={(v) => v && setPf('category', v as Category)}
              allowDeselect={false}
              disabled={Boolean(item)}
            />
            <TextInput
              label="Name"
              placeholder="SD40-2, 50' boxcar, Brick station…"
              value={p.productName}
              onChange={(e) => setPf('productName', e.currentTarget.value)}
              error={errors.productName ?? errors.name}
            />
            {ref(
              'manufacturer',
              'Manufacturer',
              p.manufacturerId,
              (v) =>
                setP((s) => ({
                  ...s,
                  manufacturerId: v,
                  productLineId: null,
                  // A track system from another maker no longer fits.
                  trackSystemId:
                    s.trackSystemId && trackSystems.data?.find((t) => t.id === s.trackSystemId)?.manufacturerId !== v
                      ? null
                      : s.trackSystemId,
                })),
              { mine: true, category },
            )}
            <TextInput
              label="Catalog number"
              placeholder="176-8521"
              value={p.catalogNumber}
              onChange={(e) => setPf('catalogNumber', e.currentTarget.value)}
              error={errors.catalogNumber}
            />
            {ref('scale', 'Scale', p.scaleId, (v) => setPf('scaleId', v))}
            {category === 'track' &&
              ref(
                'track_system',
                'Track system',
                p.trackSystemId,
                (v) => {
                  // Picking a system fills in its maker (Unitrack → Kato).
                  const maker = trackSystems.data?.find((t) => t.id === v)?.manufacturerId as string | undefined;
                  setP((s) => ({ ...s, trackSystemId: v, manufacturerId: maker ?? s.manufacturerId }));
                },
                { manufacturerId: p.manufacturerId, placeholder: 'Unitrack, Code 55…' },
              )}
            {/* Track uses the track system instead; still shown if a track product already has a line. */}
            {(category !== 'track' || p.productLineId) &&
              ref('product_line', 'Product line', p.productLineId, (v) => setPf('productLineId', v), {
                manufacturerId: p.manufacturerId,
                disabled: !p.manufacturerId || productLocked,
                placeholder: p.manufacturerId ? undefined : 'Pick a manufacturer first',
              })}
            {(category === 'locomotive' || category === 'rolling_stock') && (
              <>
                {ref('road_name', 'Road name (as made)', p.factoryRoadNameId, (v) => setPf('factoryRoadNameId', v), {
                  mine: true,
                })}
                <TextInput
                  label="Road number (as made)"
                  placeholder="06510"
                  value={p.factoryRoadNumber}
                  onChange={(e) => setPf('factoryRoadNumber', e.currentTarget.value)}
                />
                <MarkInput
                  label="Reporting mark (as made)"
                  roadMark={roadMarkOf(p.factoryRoadNameId)}
                  value={p.factoryReportingMark}
                  onChange={(v) => setPf('factoryReportingMark', v)}
                />
              </>
            )}
          </SimpleGrid>
        </fieldset>
      </Section>

      <Section title="Your copy">
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
          {!item && (
            <Select
              label="Status"
              data={(['owned', 'preordered', 'wishlist', 'draft'] as Status[]).map((s) => ({
                value: s,
                label: STATUS_LABELS[s],
              }))}
              value={f.status}
              onChange={(v) => v && setIf('status', v as Status)}
              allowDeselect={false}
            />
          )}
          {(product || linked || p.manufacturerId || p.catalogNumber) && (
            <TextInput
              label="Your name for it (optional)"
              placeholder="Shown instead of the catalog name"
              value={f.name}
              onChange={(e) => setIf('name', e.currentTarget.value)}
            />
          )}
          {item && (category === 'locomotive' || category === 'rolling_stock') && roadEditable && (
            <>
              {ref('road_name', 'Road name (now)', f.currentRoadNameId, (v) => setIf('currentRoadNameId', v), {
                mine: true,
              })}
              <TextInput
                label="Road number (now)"
                value={f.currentRoadNumber}
                onChange={(e) => setIf('currentRoadNumber', e.currentTarget.value)}
              />
              <MarkInput
                label="Reporting mark (now)"
                roadMark={roadMarkOf(f.currentRoadNameId)}
                value={f.currentReportingMark}
                onChange={(v) => setIf('currentReportingMark', v)}
              />
            </>
          )}
          {f.status === 'wishlist' && (
            <>
              <MoneyInput
                label="Most I'll pay"
                currency={currency}
                value={f.wishlistMaxPrice}
                onChange={(v) => setIf('wishlistMaxPrice', v)}
              />
              <Select
                label="Priority"
                placeholder="Not set"
                clearable
                data={[
                  { value: '1', label: 'High' },
                  { value: '2', label: 'Medium' },
                  { value: '3', label: 'Low' },
                  // Keep an older finer level visible rather than hiding it.
                  ...(f.wishlistPriority != null && f.wishlistPriority > 3
                    ? [{ value: String(f.wishlistPriority), label: `Level ${f.wishlistPriority}` }]
                    : []),
                ]}
                value={f.wishlistPriority == null ? null : String(f.wishlistPriority)}
                onChange={(v) => setIf('wishlistPriority', v == null ? null : Number(v))}
              />
            </>
          )}
          {f.status === 'preordered' && (
            <FuzzyDateInput label="Expected" value={f.eta} onChange={(v) => setIf('eta', v)} />
          )}
          {!preorder && (
            <>
              <ConditionSelect
                label="Condition"
                scale={conditionScale}
                value={f.conditionGrade}
                onChange={(v) => setIf('conditionGrade', v)}
              />
              <ConditionSelect
                label="Box condition"
                scale={conditionScale}
                value={f.boxConditionGrade}
                onChange={(v) => setIf('boxConditionGrade', v)}
              />
              {ref('packaging_type', 'Packaging', f.packagingTypeId, (v) => setIf('packagingTypeId', v))}
              {ref('location', 'Location', f.locationId, (v) => setIf('locationId', v))}
              {(settings.data?.collection.kind === 'club' || (owners.data ?? []).length > 0 || f.ownerMemberId) && (
                <OwnerSelect
                  collectionId={collectionId}
                  value={f.ownerMemberId}
                  onChange={(v) => setIf('ownerMemberId', v)}
                />
              )}
              <FuzzyDateInput label="Acquired" value={f.acquired} onChange={(v) => setIf('acquired', v)} />
              <Select
                label="How you got it"
                data={options(LABELS.acquisitionType)}
                value={f.acquisitionType}
                onChange={(v) => v && setIf('acquisitionType', v)}
                allowDeselect={false}
              />
              <Select
                label="Price is"
                data={options(LABELS.costStatus)}
                value={f.costStatus}
                onChange={(v) => v && setIf('costStatus', v)}
                allowDeselect={false}
              />
              {f.costStatus === 'paid' && (
                <MoneyInput
                  label="Price paid"
                  currency={priceCurrency}
                  value={price}
                  onChange={setPrice}
                  disabled={inPack}
                  description={
                    inPack
                      ? 'This item came in a pack: its share of the pack price is worked out from the pack.'
                      : purchase
                        ? `On ${purchase.orderNumber ? `order ${purchase.orderNumber}` : `the order of ${purchase.orderedOn}`}${
                            purchase.extrasMinor
                              ? `, plus ${formatMoney(purchase.extrasMinor, purchase.currency)} shipping/tax from that order`
                              : ''
                          }.`
                        : 'Kept on this item. Add it to an order later to include shipping, tax and the receipt.'
                  }
                />
              )}
              {f.costStatus === 'estimated' && (
                <MoneyInput
                  label="Estimated price"
                  currency={currency}
                  value={f.estimatedCost}
                  onChange={(v) => setIf('estimatedCost', v)}
                />
              )}
              <TextInput
                label="Serial number"
                value={f.serialNumber}
                onChange={(e) => setIf('serialNumber', e.currentTarget.value)}
              />
            </>
          )}
          <ReferenceMultiSelect
            label="Tags"
            collectionId={collectionId}
            kind="tag"
            value={f.tagIds}
            onChange={(v) => setIf('tagIds', v)}
            placeholder={(tags.data ?? []).length ? undefined : 'Type a tag to add it'}
          />
          {!item && category === 'track' && (
            <Checkbox
              mt="lg"
              label="Count in pieces (a lot of track)"
              checked={f.trackingMode === 'lot'}
              onChange={(e) => setIf('trackingMode', e.currentTarget.checked ? 'lot' : 'unit')}
            />
          )}
        </SimpleGrid>
        {!preorder && (
          <Checkbox label="For sale" checked={f.forSale} onChange={(e) => setIf('forSale', e.currentTarget.checked)} />
        )}
        {!preorder && f.forSale && (
          <MoneyInput
            label="Asking price"
            currency={currency}
            value={f.askingPrice}
            onChange={(v) => setIf('askingPrice', v)}
            maw={240}
          />
        )}
        {!preorder && (
          <Textarea
            label="Condition notes"
            autosize
            minRows={1}
            value={f.conditionNote}
            onChange={(e) => setIf('conditionNote', e.currentTarget.value)}
          />
        )}
        <Textarea
          label="Notes"
          autosize
          minRows={2}
          value={f.notes}
          onChange={(e) => setIf('notes', e.currentTarget.value)}
        />
        {item && !roadEditable && (category === 'locomotive' || category === 'rolling_stock') && (
          <Text size="xs" c="dimmed">
            To renumber or repaint, record a modification on the item page; that keeps the history.
          </Text>
        )}
      </Section>

      {sections.includes('locomotive') && (
        <Section title="Locomotive and DCC">
          <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="sm">
            <Select
              label="DCC"
              data={options(LABELS.dccStatus)}
              value={(d.locomotive.dccStatus as string) ?? null}
              onChange={(v) => setDf('locomotive', 'dccStatus', v)}
              clearable
            />
            {ref('decoder_model', 'Decoder', (d.locomotive.decoderModelId as string) ?? null, (v) =>
              setDf('locomotive', 'decoderModelId', v),
            )}
            <Select
              label="Decoder install"
              data={options(LABELS.decoderInstall)}
              value={(d.locomotive.decoderInstall as string) ?? null}
              onChange={(v) => setDf('locomotive', 'decoderInstall', v)}
              clearable
            />
            <NumField
              label="Short address"
              min={1}
              max={127}
              value={d.locomotive.shortAddress}
              onChange={(v) => setDf('locomotive', 'shortAddress', v)}
            />
            <NumField
              label="Long address"
              min={1}
              max={10239}
              value={d.locomotive.longAddress}
              onChange={(v) => setDf('locomotive', 'longAddress', v)}
            />
            <NumField
              label="Consist address"
              min={1}
              max={127}
              value={d.locomotive.consistAddress}
              onChange={(v) => setDf('locomotive', 'consistAddress', v)}
            />
          </SimpleGrid>
        </Section>
      )}

      {sections.includes('equipment') && (
        <Section title="Couplers, wheels and size">
          <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="sm">
            {category === 'rolling_stock' && (
              <CarTypePicker
                collectionId={collectionId}
                value={(d.equipment.carTypeId as string) ?? null}
                onChange={(v) => setDf('equipment', 'carTypeId', v)}
              />
            )}
            {ref('coupler_type', 'Couplers', (d.equipment.couplerTypeId as string) ?? null, (v) =>
              setDf('equipment', 'couplerTypeId', v),
            )}
            {ref('wheel_type', 'Wheels', (d.equipment.wheelTypeId as string) ?? null, (v) =>
              setDf('equipment', 'wheelTypeId', v),
            )}
            <NumField
              label={`Weight (${units.weight.label})`}
              min={0}
              decimals
              value={typeof d.equipment.weightG === 'number' ? units.weight.toDisplay(d.equipment.weightG) : null}
              onChange={(v) => setDf('equipment', 'weightG', v == null ? null : units.weight.fromDisplay(v))}
            />
            <NumField
              label={`Length (${units.scaleLength.label})`}
              min={0}
              decimals
              value={
                typeof d.equipment.lengthScaleFt === 'number'
                  ? units.scaleLength.toDisplay(d.equipment.lengthScaleFt)
                  : null
              }
              onChange={(v) => setDf('equipment', 'lengthScaleFt', v == null ? null : units.scaleLength.fromDisplay(v))}
            />
            <TextInput
              label="Built date (as lettered)"
              placeholder="BLT 1-79"
              value={(d.equipment.builtLabel as string) ?? ''}
              onChange={(e) => setDf('equipment', 'builtLabel', blankToNull(e.currentTarget.value))}
            />
          </SimpleGrid>
          <Group>
            <Checkbox
              label="Couplers converted"
              checked={Boolean(d.equipment.couplersConverted)}
              onChange={(e) => setDf('equipment', 'couplersConverted', e.currentTarget.checked)}
            />
            <Checkbox
              label="Coupler height checked"
              checked={Boolean(d.equipment.couplerHeightChecked)}
              onChange={(e) => setDf('equipment', 'couplerHeightChecked', e.currentTarget.checked)}
            />
            <Checkbox
              label="Resistor wheels"
              checked={Boolean(d.equipment.resistorWheels)}
              onChange={(e) => setDf('equipment', 'resistorWheels', e.currentTarget.checked)}
            />
          </Group>
        </Section>
      )}

      {sections.includes('structure') && (
        <Section title="Structure">
          <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="sm">
            <Select
              label="Build state"
              data={options(LABELS.buildState)}
              value={(d.structure.buildState as string) ?? null}
              onChange={(v) => setDf('structure', 'buildState', v)}
              clearable
            />
            <Select
              label="Construction"
              data={options(LABELS.construction)}
              value={(d.structure.construction as string) ?? null}
              onChange={(v) => setDf('structure', 'construction', v)}
              clearable
            />
            <Select
              label="Parts"
              data={options(LABELS.partsComplete)}
              value={(d.structure.partsComplete as string) ?? null}
              onChange={(v) => setDf('structure', 'partsComplete', v)}
              clearable
            />
          </SimpleGrid>
          <Checkbox
            label="Lighted"
            checked={Boolean(d.structure.lighted)}
            onChange={(e) => setDf('structure', 'lighted', e.currentTarget.checked)}
          />
        </Section>
      )}

      {sections.includes('electronics') && (
        <Section title="Electronics">
          <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="sm">
            {ref('electronics_role', 'Role', (d.electronics.roleId as string) ?? null, (v) =>
              setDf('electronics', 'roleId', v),
            )}
            <TextInput
              label="Firmware"
              value={(d.electronics.firmwareVersion as string) ?? ''}
              onChange={(e) => setDf('electronics', 'firmwareVersion', blankToNull(e.currentTarget.value))}
            />
            <TextInput
              label="Hardware revision"
              value={(d.electronics.hardwareRevision as string) ?? ''}
              onChange={(e) => setDf('electronics', 'hardwareRevision', blankToNull(e.currentTarget.value))}
            />
          </SimpleGrid>
        </Section>
      )}

      <Divider />
      <Group justify="flex-end">
        <Button variant="default" component={Link} to={item ? `${itemsPath}/${item.id}` : itemsPath}>
          Cancel
        </Button>
        <Button onClick={save} loading={busy}>
          {item ? 'Save changes' : 'Add item'}
        </Button>
      </Group>
    </Stack>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <Paper withBorder p="md" radius="md">
      <Stack gap="sm">
        <div>
          <Title order={4}>{title}</Title>
          {hint && (
            <Text size="xs" c="dimmed">
              {hint}
            </Text>
          )}
        </div>
        {children}
      </Stack>
    </Paper>
  );
}

function NumField({
  label,
  value,
  onChange,
  min,
  max,
  decimals,
}: {
  label: string;
  value: unknown;
  onChange: (v: number | null) => void;
  min?: number;
  max?: number;
  decimals?: boolean;
}) {
  return (
    <NumberInput
      label={label}
      min={min}
      max={max}
      allowDecimal={Boolean(decimals)}
      value={typeof value === 'number' ? value : ''}
      onChange={(v) => onChange(v === '' || v === undefined ? null : Number(v))}
    />
  );
}

/**
 * The reporting mark as lettered, only when it isn't the road name's own (a tank car lettered
 * "Dow Chemical" with the mark GATX). Blank = the road's mark, shown as the placeholder.
 */
function MarkInput({
  label,
  roadMark,
  value,
  onChange,
}: {
  label: string;
  roadMark: string | null;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <TextInput
      label={label}
      placeholder={roadMark ?? 'GATX'}
      description="Only if the car carries another company's mark (leased cars)"
      value={value}
      maxLength={6}
      onChange={(e) => onChange(e.currentTarget.value.toUpperCase().replace(/[^A-Z&]/g, ''))}
    />
  );
}
