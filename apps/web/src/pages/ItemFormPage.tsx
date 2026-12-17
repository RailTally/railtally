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
import { IconBarcode, IconWorldSearch } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { BarcodeScanner } from '../components/BarcodeScanner.tsx';
import { CarTypePicker } from '../components/CarTypePicker.tsx';
import { CatalogSearch } from '../components/CatalogSearch.tsx';
import { OwnerSelect, useItemOwners } from '../components/ItemOwners.tsx';
import {
  ConditionSelect,
  type FuzzyDate,
  FuzzyDateInput,
  InputGuard,
  type Money,
  MoneyInput,
  useInputGuard,
} from '../components/inputs.tsx';
import { LoadError } from '../components/LoadError.tsx';
import { Loading } from '../components/Loading.tsx';
import { ReferenceMultiSelect, ReferenceSelect } from '../components/ReferenceSelect.tsx';
import {
  contentsBody,
  type TrackShape,
  type TrackShapeError,
  TrackShapeFields,
  trackShapeErrors,
  trackShapeOf,
} from '../components/TrackShapeFields.tsx';
import { useJumpToFirstError, useUnsavedChanges } from '../components/UnsavedChanges.tsx';
import { ApiError, api, inCollection } from '../lib/api.ts';
import {
  DETAILS_FOR_CATEGORY,
  type ItemPurchase,
  type ItemView,
  LABELS,
  options,
  PRIORITY_LABELS,
  type ProductView,
  roadFieldsEditable,
} from '../lib/items.ts';
import { categoryOptions, STATUS_LABELS } from '../lib/labels.ts';
import { formatMoney } from '../lib/money.ts';
import { usePageTitle } from '../lib/page-title.ts';
import { type Category, type Status, useReferenceList, useSettings } from '../lib/queries.ts';
import { useUnits } from '../lib/units.ts';

interface ProductFields {
  category: Category;
  manufacturerId: string | null;
  productLineId: string | null;
  catalogNumber: string;
  soldOnlyInSet: boolean;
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
  saleNote: string;
  wishlistMaxPrice: Money | null;
  wishlistPriority: number | null;
  eta: FuzzyDate | null;
  tagIds: string[];
  notes: string;
}

type Details = Record<'equipment' | 'locomotive' | 'structure' | 'electronics', Record<string, unknown>>;

/** A place the item's catalog entry fills ("#14 of State Cars"). */
interface SeriesPlace {
  seriesId: string;
  seriesName: string;
  entryId: string;
  number: string | null;
  label: string;
}

/** The form's "Part of a series?": which series, at which number (empty = unnumbered). */
interface SeriesChoice {
  on: boolean;
  seriesId: string | null;
  number: string;
}

/** "#14" and "14" are the same place. */
const seriesNumber = (n: string) => n.replace(/^(#\s*)+/, '').trim();

const money = (minor: number | null, currency: string | null): Money | null =>
  minor == null || !currency ? null : { amountMinor: minor, currency };
const fuzzy = (on: string | null, precision: FuzzyDate['precision'] | null): FuzzyDate | null =>
  on && precision ? { on, precision } : null;
const blankToNull = (s: string) => (s.trim() === '' ? null : s.trim());

/** GET …/catalog/barcode-guess: a maker (and scale, number) a code's prefix suggests. */
interface BarcodeGuessAnswer {
  manufacturerId: string;
  scaleId: string | null;
  productNumber: string | null;
}

function productFieldsFrom(p: ProductView | null, item: ItemView | null, defaultScale: string | null): ProductFields {
  return {
    category: p?.category ?? item?.category ?? 'rolling_stock',
    manufacturerId: p?.manufacturerId ?? null,
    productLineId: p?.productLineId ?? null,
    catalogNumber: p?.catalogNumberRaw ?? '',
    soldOnlyInSet: p?.soldOnlyInSet ?? false,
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
    saleNote: i?.saleNote ?? '',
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
/** Fields counted track never has (core's LOT_COPY_FIELDS, plus the for-sale flag). */
const LOT_HIDDEN = [
  'conditionGrade',
  'conditionNote',
  'boxConditionGrade',
  'packagingTypeId',
  'locationId',
  'serialNumber',
  'acquired',
  'estimatedCost',
  'forSale',
  'askingPrice',
  'saleNote',
] as const;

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
  'saleNote',
  'conditionNote',
];

export function ItemFormPage() {
  const { collectionId = '', itemId } = useParams();
  const [search] = useSearchParams();
  const editing = Boolean(itemId);
  const { t } = useTranslation('items');
  usePageTitle(editing ? t('form.editTitle') : t('form.addTitle'));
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

  // The series places its catalog entry fills, for "Part of a series?" (SR4).
  const places = useQuery({
    queryKey: [collectionId, 'reference', 'series', 'of-product', item.data?.productId],
    queryFn: async () =>
      (await api<{ series: SeriesPlace[] }>(inCollection(collectionId, `/products/${item.data?.productId}/series`)))
        .series ?? [],
    enabled: Boolean(item.data?.productId),
  });

  const ready =
    settings.data &&
    (!editing || (item.data && purchase.isSuccess && (!item.data.productId || (product.data && !places.isPending))));
  if (item.isError) return <LoadError error={item.error} retry={() => item.refetch()} />;
  if (!ready) return <Loading />;
  return (
    <ItemForm
      key={`${itemId ?? 'new'}-${item.data?.version ?? 0}-${purchase.data?.lineTotalMinor ?? ''}`}
      collectionId={collectionId}
      item={item.data ?? null}
      purchase={purchase.data ?? null}
      product={product.data ?? null}
      // Places that couldn't be read hide the tick box rather than show "not in a series".
      places={places.isError ? null : (places.data ?? [])}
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
  /** null when they couldn't be loaded: the form then leaves series alone. */
  places: SeriesPlace[] | null;
  currency: string;
  conditionScale: 'plain' | 'collector';
  defaultScale: string | null;
  defaultCategory: Category | null;
}) {
  const { collectionId, item, product, currency, conditionScale } = props;
  const guard = useInputGuard();
  const settings = useSettings(collectionId);
  const [catalogOpen, setCatalogOpen] = useState(false);
  // A new item started from a box scan (2026-12-16): the code waits on the item as its box barcode
  // (a hint, CLAUDE.md 3.5); the catalog is searched for it, and failing that its prefix suggests
  // a maker. `contribute`: send the new product to the community catalog after saving.
  const [scanning, setScanning] = useState(false);
  const [boxBarcode, setBoxBarcode] = useState<string | null>(null);
  const [catalogSearchFor, setCatalogSearchFor] = useState<string | null>(null);
  const [guessed, setGuessed] = useState(false);
  // Off until ticked: ticking it is the user saying the scanned code belongs to this product
  // (CLAUDE.md 3.5: a scan never becomes a product barcode without that; Codex review of c1da3fc).
  const [contribute, setContribute] = useState(false);
  // Which scan is current: a lookup for an earlier scan (or one forgotten) must not fill the form.
  const scanSeq = useRef(0);
  // What the prefix guess put in the form, so a new scan or Forget takes back what nobody changed.
  const applied = useRef<{
    manufacturerId: string | null;
    scaleId: string | null;
    scaleWas: string | null;
    catalogNumber: string;
  } | null>(null);
  const units = useUnits(collectionId);
  const { t } = useTranslation(['items', 'common']);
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
  // Part of a series? The form edits one place; a car in several series shows the others.
  // Whether the places could be read is decided once, as the form opens: places that load later
  // (a refetch) never turn the section on half-way, unticked, as if the car were in none.
  const [placesLoaded] = useState(props.places !== null);
  const firstPlace = props.places?.[0];
  const initialSeries: SeriesChoice = {
    on: Boolean(firstPlace),
    seriesId: firstPlace?.seriesId ?? null,
    number: firstPlace?.number ?? '',
  };
  const [sc, setScState] = useState<SeriesChoice>(initialSeries);
  // What the form opened with: a later refetch of the places must not change what counts as
  // "the user changed the series" (an untouched box never writes).
  const [seriesBaseline] = useState<SeriesChoice>(initialSeries);
  // The places shown under the box: the first is the one the form edits, unless the user had
  // already chosen a series when an entry was picked (then every place of it is listed).
  const [shown, setShown] = useState({ places: props.places ?? [], editsFirst: true });
  /** The user changed the series controls: a catalog entry picked later doesn't overwrite them. */
  const seriesTouched = useRef(false);
  const setSc = (next: (s: SeriesChoice) => SeriesChoice) => {
    seriesTouched.current = true;
    setScState(next);
  };
  // A catalog entry picked on the form (New item, or an item without one) may already fill
  // places: they're shown, and the first one is filled in while the user hasn't touched the
  // series, so ticking another place is a visible move, never a silent one (Antigravity X18).
  // The baseline is read once per picked entry and kept: a refetch shows its places again but
  // never changes what counts as "where it was" (Codex Y2).
  const [pickedPlaces, setPickedPlaces] = useState<{
    productId: string;
    baseline: SeriesChoice;
    /** The series controls were changed before this entry was picked. */
    touchedBefore: boolean;
  } | null>(null);
  const pickedId = linked && linked.id !== product?.id ? linked.id : null;
  const picked = useQuery({
    queryKey: [collectionId, 'reference', 'series', 'of-product', pickedId],
    queryFn: async () =>
      (await api<{ series: SeriesPlace[] }>(inCollection(collectionId, `/products/${pickedId}/series`))).series ?? [],
    enabled: placesLoaded && pickedId !== null,
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when another entry's places arrive
  useEffect(() => {
    if (!pickedId) {
      // Dropped: back to what the form opened with, unless the user changed it.
      setPickedPlaces(null);
      setShown({ places: props.places ?? [], editsFirst: true });
      if (!seriesTouched.current) setScState(seriesBaseline);
      return;
    }
    if (!picked.data) return;
    const kept = pickedPlaces?.productId === pickedId ? pickedPlaces : null;
    const touchedBefore = kept ? kept.touchedBefore : seriesTouched.current;
    setShown({ places: picked.data, editsFirst: !touchedBefore });
    if (kept) return;
    const first = picked.data[0];
    const theirs: SeriesChoice = { on: Boolean(first), seriesId: first?.seriesId ?? null, number: first?.number ?? '' };
    if (touchedBefore) {
      // The user's choice stands and only adds a place; the entry's places stay as they are.
      setPickedPlaces({ productId: pickedId, baseline: { on: false, seriesId: null, number: '' }, touchedBefore });
    } else {
      setScState(theirs);
      setPickedPlaces({ productId: pickedId, baseline: theirs, touchedBefore });
    }
  }, [pickedId, picked.data]);
  // The picked entry's places aren't read yet (or couldn't be): the series can't be changed and
  // nothing is written to it, so a place the form never showed is never moved (Codex Y1).
  const placesWait = placesLoaded && pickedId !== null && pickedPlaces?.productId !== pickedId;
  const otherPlaces = placesLoaded ? shown.places.slice(shown.editsFirst ? 1 : 0) : [];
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
  // Counted track is only what the piece is (§13 2026-12-11): no status choice, condition,
  // place, date, price or for-sale flag. Its purchases and counts live on its orders and the
  // Track page.
  // How track is counted: a pack of pieces, a variety pack or one by one (§13 2026-12-11).
  const [shape, setShape] = useState<TrackShape>(() => trackShapeOf(product, item ? item.trackingMode : 'lot'));
  const [shapeErrors, setShapeErrors] = useState<Record<string, TrackShapeError>>({});
  const trackingMode: 'unit' | 'lot' = item
    ? item.trackingMode
    : p.category === 'track' && shape.kind !== 'single'
      ? 'lot'
      : 'unit';
  const lot = trackingMode === 'lot';
  const preorder = !lot && f.status === 'preordered';
  // Price paid shows while "Price is" says Paid or is still Unknown: typing a price makes it Paid.
  const showPrice = f.costStatus === 'paid' || f.costStatus === 'unknown';
  const savePrice = async (id: string) => {
    if (lot || preorder || !showPrice || !priceChanged || inPack) return;
    await api(inCollection(collectionId, `/items/${id}/price`), { method: 'PUT', body: price });
  };
  // A preorder not on an order yet: seller, order number, expected price and deposit start one
  // open order (like a preorder row in a spreadsheet import). Once on an order, they're edited there.
  const [pre, setPre] = useState<{
    retailerId: string | null;
    orderNumber: string;
    price: Money | null;
    deposit: Money | null;
  }>({ retailerId: null, orderNumber: '', price: null, deposit: null });
  const preorderOrderFields = preorder && !purchase && !inPack;
  const preorderOrderMissingPrice =
    preorderOrderFields && !pre.price && Boolean(pre.deposit || pre.retailerId || pre.orderNumber.trim());
  const savePreorderOrder = async (id: string) => {
    if (!preorderOrderFields || !pre.price) return;
    await api(inCollection(collectionId, `/items/${id}/preorder-order`), {
      method: 'POST',
      body: {
        retailerId: pre.retailerId,
        orderNumber: blankToNull(pre.orderNumber),
        price: pre.price,
        depositMinor: pre.deposit?.amountMinor ?? null,
      },
    });
  };
  const itemsPath = `/c/${collectionId}/items`;
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const tags = useReferenceList(collectionId, 'tag');
  // Unsaved changes: everything the form sends, compared with how it opened (WD-7).
  const snapshot = JSON.stringify([p, f, d, linked?.id ?? null, price, shape, pre, sc]);
  const [opened] = useState(snapshot);
  const unsaved = useUnsavedChanges(snapshot !== opened || guard.invalid);
  const firstError = useJumpToFirstError();
  useEffect(() => {
    if (Object.keys(errors).length > 0 || Object.keys(shapeErrors).length > 0) firstError.jump();
  }, [errors, shapeErrors, firstError.jump]);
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
  // A new item, or one with no product yet (a draft from show mode or Claude), may pick one.
  const canPickProduct = !item || !item.productId;
  const productLocked = canPickProduct && linked !== null;
  const roadEditable = roadFieldsEditable(item);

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

  // An item without a product: its own name, as typed before a catalog product was picked.
  const [ownName, setOwnName] = useState<string | null>(null);
  // Its product fields as they were before the pick, so "Don't use it" puts them all back.
  const [ownFields, setOwnFields] = useState<ProductFields | null>(null);
  // The product picked last, so a slow fetch of an earlier pick doesn't overwrite it.
  const picking = useRef<string | null>(null);
  const pickProduct = (prod: ProductView) => {
    setLinked(prod);
    // It moves to "your name" (clear it there to use the product's). Picking another while one
    // is picked keeps the item's own name, not the dropped product's (Codex reviews).
    if (item && !item.productId) {
      const own = linked !== null && ownName !== null ? ownName : p.productName;
      setOwnName(own);
      setOwnFields(linked !== null && ownFields !== null ? ownFields : p);
      setIf('name', own.trim() ? own : '');
    }
    setP(productFieldsFrom(prod, null, null));
    picking.current = prod.id;
    if (prod.category !== 'track') return;
    setShape((s) => trackShapeOf(prod, s.kind === 'single' ? 'unit' : 'lot'));
    // A product from a list (the "already in your catalog" match) comes without its contents: a
    // variety pack would look like a plain pack of 1. Fetch the whole product for its shape.
    if (prod.contents === undefined)
      api<ProductView>(inCollection(collectionId, `/products/${prod.id}`))
        .then((full) => {
          if (picking.current !== prod.id) return; // another was picked meanwhile
          setLinked(full);
          setShape((s) => trackShapeOf(full, s.kind === 'single' ? 'unit' : 'lot'));
        })
        // The list's copy stays; Save checks the shape against the product anyway.
        .catch(() => undefined);
  };

  const dropProduct = () => {
    setLinked(null);
    picking.current = null;
    // An item without a product gets its own name back as its name.
    if (item && !item.productId && ownName !== null) {
      // All the fields go back, not only the name: else saving makes a local product out of the
      // dropped catalog entry (Antigravity T5).
      const before = ownFields;
      setP((s) => ({ ...(before ?? s), productName: ownName }));
      setIf('name', '');
      // Whatever is typed in Name from here is the item's own name for the next pick.
      setOwnName(null);
      setOwnFields(null);
    }
  };

  const fail = (err: unknown) => {
    if (err instanceof ApiError) {
      setErrors(Object.fromEntries(Object.entries(err.fields).map(([k, v]) => [k, v[0] ?? 'invalid'])));
      notifications.show({ color: 'red', message: err.message });
    } else {
      notifications.show({ color: 'red', message: t('form.saveFailed') });
    }
  };

  const productBody = () => ({
    category: p.category,
    name: p.productName.trim() || f.name.trim(),
    manufacturerId: p.manufacturerId,
    productLineId: p.productLineId,
    catalogNumber: p.soldOnlyInSet ? null : blankToNull(p.catalogNumber),
    soldOnlyInSet: p.soldOnlyInSet,
    scaleId: p.scaleId,
    trackSystemId: p.category === 'track' ? p.trackSystemId : null,
    factoryRoadNameId: p.factoryRoadNameId,
    factoryRoadNumber: blankToNull(p.factoryRoadNumber),
    factoryReportingMark: blankToNull(p.factoryReportingMark.toUpperCase()),
    // Counted track: a variety pack is counted in whole packs, so it holds 1 "piece" per pack.
    ...(p.category === 'track' && lot ? { piecesPerPack: shape.kind === 'variety' ? 1 : shape.piecesPerPack } : {}),
  });

  // A variety pack's contents: new pieces become track products of the pack's maker, scale and
  // system (one piece per pack), made by the server with the list.
  const contentsChanged = (before: ProductView | null) => {
    const was = (before?.contents ?? []).map((c) => [c.childProductId, c.quantity]);
    const now = shape.contents.map((r) => [r.productId, r.quantity]);
    return JSON.stringify(was) !== JSON.stringify(now);
  };
  // A new variety pack sends its contents with it: the server makes the pack, its new pieces
  // and the list in one step, so a refused list leaves no pack behind to be made twice on the
  // next save (Codex review of 20ec027; Antigravity review W2).
  const newProductContents = () => (lot && shape.kind === 'variety' ? { contents: contentsBody(shape.contents) } : {});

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
      saleNote: f.forSale ? blankToNull(f.saleNote) : null,
      wishlistMaxPrice: f.wishlistMaxPrice,
      wishlistPriority: f.wishlistPriority,
      eta: f.eta,
      tagIds: f.tagIds,
      notes: blankToNull(f.notes),
    };
    // Hidden for counted track; anything typed before ticking "Count in pieces" isn't sent.
    if (lot) {
      for (const k of LOT_HIDDEN) delete all[k];
    }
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

  const wantsSeries = !lot && sc.on;
  /**
   * The series place, after the catalog entry and item are saved. Only a change the user made is
   * sent; a car given another catalog entry leaves the old one's places alone (they're that
   * entry's). The new place is set before the old one is taken away, so a refused move keeps the
   * car where it was. The item is already saved by then, so a refusal is reported, not thrown:
   * pressing Save again would add the item a second time.
   */
  const saveSeries = async (productId: string | null, before: string | null) => {
    if (!productId || !placesLoaded || lot) return;
    if (productId === pickedId && placesWait) return;
    // Where the catalog entry was before this save: as the form opened, or as the picked entry's
    // places were read (only when they were shown on the form).
    const was =
      productId === before
        ? seriesBaseline
        : pickedPlaces?.productId === productId
          ? pickedPlaces.baseline
          : { on: false, seriesId: null, number: '' };
    const want = wantsSeries && sc.seriesId ? sc.seriesId : null;
    const wasId = was.on ? was.seriesId : null;
    const untouched =
      sc.on === was.on && sc.seriesId === was.seriesId && seriesNumber(sc.number) === seriesNumber(was.number);
    if (untouched) return;
    let stage: 'new' | 'old' = 'new';
    try {
      if (want && (want !== wasId || seriesNumber(sc.number) !== seriesNumber(was.number))) {
        await api(inCollection(collectionId, `/products/${productId}/series/${want}`), {
          method: 'PUT',
          // A new place is named after the catalog entry ("#14 Ohio"), as the import does.
          body: { number: seriesNumber(sc.number) || null },
        });
      }
      if (wasId && wasId !== want) {
        stage = 'old';
        await api(inCollection(collectionId, `/products/${productId}/series/${wasId}`), { method: 'DELETE' });
      }
    } catch (err) {
      if (stage === 'old' && want) {
        // The new place is set; only taking it out of the old series failed.
        notifications.show({ color: 'red', message: t('form.seriesOldNotRemoved') });
        return;
      }
      notifications.show({
        color: 'red',
        message: t('form.seriesNotSaved', {
          reason: err instanceof ApiError ? err.message : t('form.saveFailed'),
        }),
      });
    }
  };

  const lookupOn = !!settings.data?.install.catalogLookup;
  // The form as it is now, for a guess that arrives after an await.
  const pNow = useRef(p);
  pNow.current = p;
  /** Takes back what the last prefix guess filled in, where the field still holds the guess. */
  const takeBackGuess = () => {
    const was = applied.current;
    applied.current = null;
    setGuessed(false);
    if (!was) return;
    setP((s) => ({
      ...s,
      manufacturerId: was.manufacturerId && s.manufacturerId === was.manufacturerId ? null : s.manufacturerId,
      scaleId: was.scaleId && s.scaleId === was.scaleId ? was.scaleWas : s.scaleId,
      catalogNumber: was.catalogNumber && s.catalogNumber === was.catalogNumber ? '' : s.catalogNumber,
    }));
  };
  const forgetScan = () => {
    scanSeq.current += 1;
    // A tick confirmed that code only: the next one is confirmed afresh (Codex review of f91b25d).
    setContribute(false);
    takeBackGuess();
    setBoxBarcode(null);
  };
  /** A box scanned on a new item: the catalog's product for it, or else a maker its prefix suggests. */
  const scanned = async (code: string) => {
    const seq = ++scanSeq.current;
    const current = () => seq === scanSeq.current;
    setScanning(false);
    takeBackGuess();
    setContribute(false);
    setBoxBarcode(code);
    // Only a plain 8-14 digit barcode is looked up: a Code 128/39 code with letters is a maker's
    // code, and the catalog search box would read anything else as a product number.
    if (!lookupOn || !/^\d{8,14}$/.test(code)) return;
    const q = encodeURIComponent(code);
    try {
      const found = await api<{ items: unknown[] }>(inCollection(collectionId, `/catalog/search?barcode=${q}`));
      if (!current()) return;
      if (found.items.length > 0) {
        setCatalogSearchFor(code);
        setCatalogOpen(true);
        return;
      }
      const { guess } = await api<{ guess: BarcodeGuessAnswer | null }>(
        inCollection(collectionId, `/catalog/barcode-guess?code=${q}`),
      );
      if (!guess || !current()) return;
      // Only empty fields (and the collection's default scale, which nobody picked).
      const s = pNow.current;
      const next = {
        ...s,
        manufacturerId: s.manufacturerId ?? guess.manufacturerId,
        scaleId: guess.scaleId && (!s.scaleId || s.scaleId === props.defaultScale) ? guess.scaleId : s.scaleId,
        catalogNumber: s.catalogNumber.trim() ? s.catalogNumber : (guess.productNumber ?? ''),
      };
      const filled = {
        manufacturerId: next.manufacturerId !== s.manufacturerId ? next.manufacturerId : null,
        scaleId: next.scaleId !== s.scaleId ? next.scaleId : null,
        scaleWas: s.scaleId,
        catalogNumber: next.catalogNumber !== s.catalogNumber ? next.catalogNumber : '',
      };
      // Nothing filled in (every field already had a value): no "guessed" note either.
      if (!filled.manufacturerId && !filled.scaleId && !filled.catalogNumber) return;
      applied.current = filled;
      setP(next);
      setGuessed(true);
    } catch {
      // The catalog didn't answer: the scan is still kept as the box barcode.
    }
  };
  // Sending needs both catalog switches (an administrator's), a product this item makes, and the
  // scanned code to send with it.
  // Counted track keeps no box barcode (the Track page holds its packs), so it never scans.
  const canContribute = !item && !lot && !!boxBarcode && lookupOn && !!settings.data?.install.catalogSubmit && !linked;

  const save = async () => {
    // A box holding a value that isn't valid yet: go to it, as for any other error (P1).
    if (guard.blocked()) {
      firstError.jump();
      return;
    }
    setErrors({});
    // Ticking "No product number of its own" says what the product is, so it makes one too.
    const hasProductInfo = Boolean(p.manufacturerId || p.catalogNumber.trim() || p.soldOnlyInSet);
    if (!item && !hasProductInfo && !p.productName.trim() && !f.name.trim()) {
      setErrors({ productName: t('form.needName') });
      return;
    }
    if (preorderOrderMissingPrice) {
      setErrors({ preorderPrice: t('form.preorderNeedsPrice') });
      return;
    }
    if (wantsSeries && !sc.seriesId) {
      setErrors({ series: t('form.seriesPick') });
      return;
    }
    if (wantsSeries && placesWait) {
      setErrors({ series: t(picked.isError ? 'form.seriesPlacesFailed' : 'form.seriesPlacesWait') });
      return;
    }
    const trackProblems = lot && !productLocked ? trackShapeErrors(shape) : {};
    setShapeErrors(trackProblems);
    if (Object.keys(trackProblems).length > 0) return;
    setBusy(true);
    try {
      if (!item) {
        let productId = linked?.id ?? null;
        // Counted track always gets a product: it holds the pieces per pack (and contents).
        // A series place belongs to a catalog entry, so ticking one makes the entry (SR4).
        if (!productId && (hasProductInfo || lot || wantsSeries)) {
          productId = (
            await api<{ product: ProductView }>(inCollection(collectionId, '/products'), {
              method: 'POST',
              body: { ...productBody(), ...newProductContents() },
            })
          ).product.id;
        }
        const created = await api<ItemView>(inCollection(collectionId, '/items'), {
          method: 'POST',
          body: {
            // A new preorder doesn't send the fields it hides (anything typed before switching).
            ...itemBody(preorder ? (k) => !PREORDER_HIDDEN.includes(k) : undefined),
            ...(productId ? { productId } : { category, name: blankToNull(f.name) ?? blankToNull(p.productName) }),
            status: lot ? 'owned' : f.status,
            trackingMode,
            ...(boxBarcode && !lot ? { boxBarcode } : {}),
            ...detailBody(false),
          },
        });
        await savePrice(created.id);
        await savePreorderOrder(created.id);
        await saveSeries(productId, null);
        await queryClient.invalidateQueries({ queryKey: [collectionId, 'items'] });
        await queryClient.invalidateQueries({ queryKey: [collectionId, 'reference', 'series'] });
        notifications.show({ message: t('form.added') });
        // Counted track lives on the Track page, where its purchases and counts are recorded.
        if (lot) {
          await queryClient.invalidateQueries({ queryKey: [collectionId, 'track'] });
          unsaved.allowLeave();
          navigate(`/c/${collectionId}/track`);
        } else {
          // "Send to the community catalog": the scan becomes the new product's barcode (you're
          // holding the box), then the item page opens the Send dialog, which shows what goes.
          const offerSend = canContribute && contribute && !!productId && !linked && created.status !== 'draft';
          let sendNow = offerSend;
          if (offerSend) {
            try {
              await api(inCollection(collectionId, `/items/${created.id}/confirm-box-barcode`), { method: 'POST' });
            } catch (err) {
              // The item is saved; its barcode still waits on it, so there's nothing to send yet.
              sendNow = false;
              notifications.show({
                color: 'red',
                message: t('form.barcodeNotConfirmed', {
                  reason: err instanceof ApiError ? err.message : t('form.saveFailed'),
                }),
              });
            }
          }
          unsaved.allowLeave();
          navigate(`${itemsPath}/${created.id}`, sendNow ? { state: { offerSend: true } } : undefined);
        }
        return;
      }

      // Editing: the catalog entry first (if it changed), then the item.
      let productId = item.productId;
      // A corrected road name/number reaches this item too (W20): its version goes up with it.
      let itemVersion = item.version;
      if (product) {
        const body = productBody();
        const prev: Record<string, unknown> = {
          category: product.category,
          name: product.name,
          manufacturerId: product.manufacturerId,
          productLineId: product.productLineId,
          catalogNumber: product.catalogNumberRaw,
          soldOnlyInSet: product.soldOnlyInSet ?? false,
          scaleId: product.scaleId,
          trackSystemId: product.trackSystemId,
          factoryRoadNameId: product.factoryRoadNameId,
          factoryRoadNumber: product.factoryRoadNumber,
          factoryReportingMark: product.factoryReportingMark,
          piecesPerPack: product.piecesPerPack,
        };
        const changed: Record<string, unknown> = Object.fromEntries(
          Object.entries(body).filter(([k, v]) => !same(v, prev[k])),
        );
        delete changed.category; // an item's category can't change
        // Pack size and contents go in the same request, so a refused size never leaves a
        // variety pack without its contents (Codex review of fe176b8).
        const variety = lot && shape.kind === 'variety';
        if (variety && contentsChanged(product)) changed.contents = contentsBody(shape.contents);
        else if (lot && !variety && (product.contents ?? []).length > 0) changed.contents = [];
        if (Object.keys(changed).length) {
          const saved = await api<{ correctedItemIds?: string[] }>(
            inCollection(collectionId, `/products/${product.id}`),
            { method: 'PATCH', body: { version: product.version, ...changed } },
          );
          if (saved.correctedItemIds?.includes(item.id)) itemVersion += 1;
        }
      } else if (linked) {
        // Picked in the community catalog: the item takes that product (its name stood in for one).
        productId = linked.id;
      } else if (hasProductInfo || lot || wantsSeries) {
        productId = (
          await api<{ product: ProductView }>(inCollection(collectionId, '/products'), {
            method: 'POST',
            body: { ...productBody(), category: item.category, ...newProductContents() },
          })
        ).product.id;
      }
      const changedItem = itemBody((k) => !same(f[k], initialI[k]));
      // Linking: the item's own name moved to "your name" (pickProduct); cleared there, it goes.
      if (!product && linked) changedItem.name = blankToNull(f.name);
      else if (!product && !hasProductInfo && !same(p.productName, initialP.productName)) {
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
          body: { version: itemVersion, ...patch },
        });
      }
      // After the item's own changes: a price kept on the item bumps its version.
      await savePrice(item.id);
      await savePreorderOrder(item.id);
      await saveSeries(productId, item.productId);
      await queryClient.invalidateQueries({ queryKey: [collectionId] });
      notifications.show({ message: t('form.saved') });
      unsaved.allowLeave();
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
    <InputGuard value={guard}>
      <Stack maw={860} gap="md" pb="xl" ref={firstError.ref}>
        {unsaved.prompt}
        <Group justify="space-between">
          <Title order={2}>{item ? t('form.editTitle') : t('form.addTitle')}</Title>
          <Anchor
            component={Link}
            to={item ? `${itemsPath}/${item.id}` : itemsPath}
            size="sm"
            onClick={unsaved.allowLeave}
          >
            {t('form.cancel')}
          </Anchor>
        </Group>

        <Section title={t('form.whatIsIt')} hint={item && product ? t('form.catalogHint') : undefined}>
          {!item && match.data && match.data.length > 0 && (
            <Alert color="brass" title={t('form.alreadyInCatalog')}>
              <Stack gap={6}>
                {match.data.map((m) => (
                  <Group key={m.id} justify="space-between">
                    <Text size="sm">{m.name}</Text>
                    <Button size="xs" variant="light" onClick={() => pickProduct(m)}>
                      {t('form.useThis')}
                    </Button>
                  </Group>
                ))}
              </Stack>
            </Alert>
          )}
          {canPickProduct && !linked && (!item || settings.data?.install.catalogLookup) && (
            <Group justify="flex-end" gap="xs">
              {!item && !lot && (
                <Button
                  size="xs"
                  variant="light"
                  leftSection={<IconBarcode size={14} />}
                  onClick={() => setScanning(true)}
                >
                  {t('form.scanBox')}
                </Button>
              )}
              {settings.data?.install.catalogLookup && (
                <Button
                  size="xs"
                  variant="light"
                  leftSection={<IconWorldSearch size={14} />}
                  onClick={() => {
                    setCatalogSearchFor(null);
                    setCatalogOpen(true);
                  }}
                >
                  {t('catalog.find')}
                </Button>
              )}
            </Group>
          )}
          {!item && !lot && boxBarcode && (
            <Alert color="brass" variant="light" icon={<IconBarcode size={18} />}>
              <Stack gap={6}>
                <Text size="sm">{t('form.boxScanned', { code: boxBarcode })}</Text>
                {guessed && <Text size="sm">{t('form.fromPrefix')}</Text>}
                {canContribute && (
                  <Checkbox
                    label={t('form.contribute')}
                    description={t('form.contributeHint')}
                    checked={contribute}
                    onChange={(e) => setContribute(e.currentTarget.checked)}
                  />
                )}
                <Group>
                  <Button size="xs" variant="subtle" onClick={forgetScan}>
                    {t('form.forgetScan')}
                  </Button>
                </Group>
              </Stack>
            </Alert>
          )}
          <BarcodeScanner
            opened={scanning}
            title={t('form.scanBox')}
            onClose={() => setScanning(false)}
            onDetected={(code) => void scanned(code)}
          />
          {catalogOpen && (
            <CatalogSearch
              collectionId={collectionId}
              initial={catalogSearchFor ?? p.catalogNumber}
              searchNow={catalogSearchFor !== null}
              category={item ? item.category : undefined}
              onClose={() => setCatalogOpen(false)}
              onPick={pickProduct}
            />
          )}
          {productLocked && (
            <Alert color="rtgreen">
              <Group justify="space-between">
                <Text size="sm">{t('form.usingEntry', { name: linked?.name ?? '' })}</Text>
                <Button size="xs" variant="subtle" onClick={dropProduct}>
                  {t('form.dontUse')}
                </Button>
              </Group>
            </Alert>
          )}
          <fieldset disabled={productLocked} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
            <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
              <Select
                label={t('form.category')}
                data={categoryOptions()}
                value={category}
                onChange={(v) => v && setPf('category', v as Category)}
                allowDeselect={false}
                disabled={Boolean(item)}
              />
              <TextInput
                label={t('form.name')}
                placeholder={t('form.namePlaceholder')}
                value={p.productName}
                onChange={(e) => setPf('productName', e.currentTarget.value)}
                error={errors.productName ?? errors.name}
              />
              {ref(
                'manufacturer',
                t('form.manufacturer'),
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
                label={t('form.catalogNumber')}
                description={t('form.productNumberHint')}
                placeholder={t('form.catalogPlaceholder')}
                value={p.soldOnlyInSet ? '' : p.catalogNumber}
                disabled={p.soldOnlyInSet}
                onChange={(e) => setPf('catalogNumber', e.currentTarget.value)}
                error={errors.catalogNumber}
              />
              {/* A set's piece sold only in the set, such as its coaches (the maintainer, 2026-12-12). */}
              <Checkbox
                label={t('form.soldOnlyInSet')}
                description={t('form.soldOnlyInSetHint')}
                checked={p.soldOnlyInSet}
                onChange={(e) => {
                  const only = e.currentTarget.checked;
                  // The number goes too, so matching, the catalog search and "has product info"
                  // don't keep using a number the box no longer shows (Q5).
                  setP((s) => ({ ...s, soldOnlyInSet: only, catalogNumber: only ? '' : s.catalogNumber }));
                }}
              />
              {ref('scale', t('form.scale'), p.scaleId, (v) => setPf('scaleId', v))}
              {category === 'track' &&
                ref(
                  'track_system',
                  t('form.trackSystem'),
                  p.trackSystemId,
                  (v) => {
                    // Picking a system fills in its maker (Unitrack → Kato).
                    const maker = trackSystems.data?.find((t) => t.id === v)?.manufacturerId as string | undefined;
                    setP((s) => ({ ...s, trackSystemId: v, manufacturerId: maker ?? s.manufacturerId }));
                  },
                  { manufacturerId: p.manufacturerId, placeholder: t('form.trackSystemPlaceholder') },
                )}
              {/* Track uses the track system instead; still shown if a track product already has a line. */}
              {(category !== 'track' || p.productLineId) &&
                ref('product_line', t('form.productLine'), p.productLineId, (v) => setPf('productLineId', v), {
                  manufacturerId: p.manufacturerId,
                  disabled: !p.manufacturerId || productLocked,
                  placeholder: p.manufacturerId ? undefined : t('form.pickMakerFirst'),
                })}
              {(category === 'locomotive' || category === 'rolling_stock') && (
                <>
                  {ref('road_name', t('form.roadAsMade'), p.factoryRoadNameId, (v) => setPf('factoryRoadNameId', v), {
                    mine: true,
                  })}
                  <TextInput
                    label={t('form.numberAsMade')}
                    placeholder={t('form.numberPlaceholder')}
                    value={p.factoryRoadNumber}
                    onChange={(e) => setPf('factoryRoadNumber', e.currentTarget.value)}
                  />
                  <MarkInput
                    label={t('form.markAsMade')}
                    roadMark={roadMarkOf(p.factoryRoadNameId)}
                    value={p.factoryReportingMark}
                    onChange={(v) => setPf('factoryReportingMark', v)}
                  />
                </>
              )}
            </SimpleGrid>
          </fieldset>
          {!lot && placesLoaded && (
            <Stack gap="xs">
              <Checkbox
                label={t('form.partOfSeries')}
                description={t('form.partOfSeriesHint')}
                checked={sc.on}
                disabled={placesWait}
                onChange={(e) => {
                  const on = e.currentTarget.checked;
                  setSc((s) => ({ ...s, on }));
                }}
              />
              {sc.on && (
                <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
                  {ref('series', t('form.series'), sc.seriesId, (v) => setSc((s) => ({ ...s, seriesId: v })), {
                    error: errors.series,
                    placeholder: t('form.seriesPlaceholder'),
                    disabled: placesWait,
                  })}
                  <TextInput
                    label={t('form.seriesNumber')}
                    description={t('form.seriesNumberHint')}
                    placeholder={t('form.seriesNumberPlaceholder')}
                    value={sc.number}
                    disabled={placesWait}
                    maxLength={20}
                    onChange={(e) => {
                      const number = e.currentTarget.value;
                      setSc((s) => ({ ...s, number }));
                    }}
                  />
                </SimpleGrid>
              )}
              {placesWait && picked.isError && <LoadError error={picked.error} retry={() => picked.refetch()} />}
              {placesWait && !picked.isError && (
                <Text size="xs" c="dimmed">
                  {t('form.seriesPlacesReading')}
                </Text>
              )}
              {otherPlaces.length > 0 && (
                <Text size="xs" c="dimmed">
                  {t('form.alsoInSeries', {
                    places: otherPlaces
                      .map((pl) => (pl.number ? `#${pl.number} ${pl.seriesName}` : `${pl.label} (${pl.seriesName})`))
                      .join(', '),
                  })}
                </Text>
              )}
            </Stack>
          )}
          {category === 'track' && (!item || lot) && (
            <TrackShapeFields
              collectionId={collectionId}
              value={shape}
              onChange={setShape}
              canChooseSingle={!item}
              productId={item?.productId ?? linked?.id ?? null}
              locked={productLocked}
              errors={shapeErrors}
            />
          )}
        </Section>

        <Section title={t('form.yourCopy')}>
          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
            {!item && !lot && (
              <Select
                label={t('form.status')}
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
                label={t('form.yourName')}
                placeholder={t('form.yourNamePlaceholder')}
                value={f.name}
                onChange={(e) => setIf('name', e.currentTarget.value)}
              />
            )}
            {item && (category === 'locomotive' || category === 'rolling_stock') && roadEditable && (
              <>
                {ref('road_name', t('form.roadNow'), f.currentRoadNameId, (v) => setIf('currentRoadNameId', v), {
                  mine: true,
                })}
                <TextInput
                  label={t('form.numberNow')}
                  value={f.currentRoadNumber}
                  onChange={(e) => setIf('currentRoadNumber', e.currentTarget.value)}
                />
                <MarkInput
                  label={t('form.markNow')}
                  roadMark={roadMarkOf(f.currentRoadNameId)}
                  value={f.currentReportingMark}
                  onChange={(v) => setIf('currentReportingMark', v)}
                />
              </>
            )}
            {!lot && f.status === 'wishlist' && (
              <>
                <MoneyInput
                  label={t('form.maxPrice')}
                  currency={currency}
                  value={f.wishlistMaxPrice}
                  onChange={(v) => setIf('wishlistMaxPrice', v)}
                />
                <Select
                  label={t('form.priority')}
                  placeholder={t('form.notSet')}
                  clearable
                  data={[
                    { value: '1', label: PRIORITY_LABELS[1] ?? '' },
                    { value: '2', label: PRIORITY_LABELS[2] ?? '' },
                    { value: '3', label: PRIORITY_LABELS[3] ?? '' },
                    // Keep an older finer level visible rather than hiding it.
                    ...(f.wishlistPriority != null && f.wishlistPriority > 3
                      ? [{ value: String(f.wishlistPriority), label: t('form.level', { level: f.wishlistPriority }) }]
                      : []),
                  ]}
                  value={f.wishlistPriority == null ? null : String(f.wishlistPriority)}
                  onChange={(v) => setIf('wishlistPriority', v == null ? null : Number(v))}
                />
              </>
            )}
            {preorder && <FuzzyDateInput label={t('form.expected')} value={f.eta} onChange={(v) => setIf('eta', v)} />}
            {preorder && purchase && (
              <Text size="sm" c="dimmed" mt="lg">
                {t('form.preorderOnOrder')}{' '}
                <Anchor component={Link} to={`/c/${collectionId}/orders/${purchase.orderId}`} size="sm">
                  {purchase.orderNumber
                    ? t('form.preorderOrderNumber', { number: purchase.orderNumber })
                    : t('form.preorderOrderDate', { date: purchase.orderedOn })}
                </Anchor>
              </Text>
            )}
            {preorderOrderFields && (
              <>
                <MoneyInput
                  label={t('form.preorderPrice')}
                  description={t('form.preorderPriceHint')}
                  currency={currency}
                  value={pre.price}
                  onChange={(v) => setPre((s) => ({ ...s, price: v }))}
                  error={errors.preorderPrice}
                />
                <MoneyInput
                  label={t('form.preorderDeposit')}
                  description={t('form.preorderDepositHint')}
                  currency={currency}
                  value={pre.deposit}
                  onChange={(v) => setPre((s) => ({ ...s, deposit: v }))}
                />
                {ref('retailer', t('form.preorderSeller'), pre.retailerId, (v) =>
                  setPre((s) => ({ ...s, retailerId: v })),
                )}
                <TextInput
                  label={t('form.preorderNumber')}
                  value={pre.orderNumber}
                  onChange={(e) => {
                    const v = e.currentTarget.value;
                    setPre((s) => ({ ...s, orderNumber: v }));
                  }}
                />
              </>
            )}
            {!preorder && !lot && (
              <>
                <ConditionSelect
                  label={t('form.condition')}
                  scale={conditionScale}
                  value={f.conditionGrade}
                  onChange={(v) => setIf('conditionGrade', v)}
                />
                <ConditionSelect
                  label={t('form.boxCondition')}
                  scale={conditionScale}
                  value={f.boxConditionGrade}
                  onChange={(v) => setIf('boxConditionGrade', v)}
                />
                {ref('packaging_type', t('form.packaging'), f.packagingTypeId, (v) => setIf('packagingTypeId', v))}
                {ref('location', t('form.location'), f.locationId, (v) => setIf('locationId', v))}
                {(settings.data?.collection.kind === 'club' || (owners.data ?? []).length > 0 || f.ownerMemberId) && (
                  <OwnerSelect
                    collectionId={collectionId}
                    value={f.ownerMemberId}
                    onChange={(v) => setIf('ownerMemberId', v)}
                  />
                )}
                <FuzzyDateInput label={t('form.acquired')} value={f.acquired} onChange={(v) => setIf('acquired', v)} />
                <Select
                  label={t('form.howGot')}
                  data={options(LABELS.acquisitionType)}
                  value={f.acquisitionType}
                  onChange={(v) => v && setIf('acquisitionType', v)}
                  allowDeselect={false}
                />
                <Select
                  label={t('form.priceIs')}
                  data={options(LABELS.costStatus)}
                  value={f.costStatus}
                  onChange={(v) => v && setIf('costStatus', v)}
                  allowDeselect={false}
                />
                {showPrice && (
                  <MoneyInput
                    label={t('form.pricePaid')}
                    currency={priceCurrency}
                    value={price}
                    onChange={setPrice}
                    disabled={inPack}
                    description={
                      inPack
                        ? t('form.inPack')
                        : purchase
                          ? (() => {
                              const extras = purchase.extrasMinor
                                ? formatMoney(purchase.extrasMinor, purchase.currency)
                                : null;
                              if (purchase.orderNumber)
                                return extras
                                  ? t('form.onOrderNumberExtras', { number: purchase.orderNumber, extras })
                                  : t('form.onOrderNumber', { number: purchase.orderNumber });
                              return extras
                                ? t('form.onOrderDateExtras', { date: purchase.orderedOn, extras })
                                : t('form.onOrderDate', { date: purchase.orderedOn });
                            })()
                          : t('form.keptOnItem')
                    }
                  />
                )}
                {f.costStatus === 'estimated' && (
                  <MoneyInput
                    label={t('form.estimatedPrice')}
                    currency={currency}
                    value={f.estimatedCost}
                    onChange={(v) => setIf('estimatedCost', v)}
                  />
                )}
                <TextInput
                  label={t('form.serial')}
                  value={f.serialNumber}
                  onChange={(e) => setIf('serialNumber', e.currentTarget.value)}
                />
              </>
            )}
            <ReferenceMultiSelect
              label={t('form.tags')}
              collectionId={collectionId}
              kind="tag"
              value={f.tagIds}
              onChange={(v) => setIf('tagIds', v)}
              placeholder={(tags.data ?? []).length ? undefined : t('form.typeTag')}
            />
          </SimpleGrid>
          {!preorder && !lot && (
            <Checkbox
              label={t('form.forSale')}
              checked={f.forSale}
              onChange={(e) => setIf('forSale', e.currentTarget.checked)}
            />
          )}
          {!preorder && !lot && f.forSale && (
            <MoneyInput
              label={t('form.askingPrice')}
              currency={currency}
              value={f.askingPrice}
              onChange={(v) => setIf('askingPrice', v)}
              maw={240}
            />
          )}
          {/* Shown only while For sale is ticked, so it never clutters other items (maintainer, FS1). */}
          {!preorder && !lot && f.forSale && (
            <Textarea
              label={t('form.saleNote')}
              description={t('form.saleNoteHint')}
              autosize
              minRows={1}
              maxLength={300}
              value={f.saleNote}
              onChange={(e) => setIf('saleNote', e.currentTarget.value)}
            />
          )}
          {!preorder && !lot && (
            <Textarea
              label={t('form.conditionNotes')}
              autosize
              minRows={1}
              value={f.conditionNote}
              onChange={(e) => setIf('conditionNote', e.currentTarget.value)}
            />
          )}
          <Textarea
            label={t('form.notes')}
            autosize
            minRows={2}
            value={f.notes}
            onChange={(e) => setIf('notes', e.currentTarget.value)}
          />
          {item && !roadEditable && (category === 'locomotive' || category === 'rolling_stock') && (
            <Text size="xs" c="dimmed">
              {t('form.renumberHint')}
            </Text>
          )}
        </Section>

        {sections.includes('locomotive') && (
          <Section title={t('form.locoTitle')}>
            <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="sm">
              <Select
                label={t('form.dcc')}
                data={options(LABELS.dccStatus)}
                value={(d.locomotive.dccStatus as string) ?? null}
                onChange={(v) => setDf('locomotive', 'dccStatus', v)}
                clearable
              />
              {ref('decoder_model', t('form.decoder'), (d.locomotive.decoderModelId as string) ?? null, (v) =>
                setDf('locomotive', 'decoderModelId', v),
              )}
              <Select
                label={t('form.decoderInstall')}
                data={options(LABELS.decoderInstall)}
                value={(d.locomotive.decoderInstall as string) ?? null}
                onChange={(v) => setDf('locomotive', 'decoderInstall', v)}
                clearable
              />
              <NumField
                label={t('form.shortAddress')}
                min={1}
                max={127}
                value={d.locomotive.shortAddress}
                onChange={(v) => setDf('locomotive', 'shortAddress', v)}
              />
              <NumField
                label={t('form.longAddress')}
                min={1}
                max={10239}
                value={d.locomotive.longAddress}
                onChange={(v) => setDf('locomotive', 'longAddress', v)}
              />
              <NumField
                label={t('form.consistAddress')}
                min={1}
                max={127}
                value={d.locomotive.consistAddress}
                onChange={(v) => setDf('locomotive', 'consistAddress', v)}
              />
            </SimpleGrid>
          </Section>
        )}

        {sections.includes('equipment') && (
          <Section title={t('form.equipmentTitle')}>
            <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="sm">
              {category === 'rolling_stock' && (
                <CarTypePicker
                  collectionId={collectionId}
                  value={(d.equipment.carTypeId as string) ?? null}
                  onChange={(v) => setDf('equipment', 'carTypeId', v)}
                />
              )}
              {ref('coupler_type', t('form.couplers'), (d.equipment.couplerTypeId as string) ?? null, (v) =>
                setDf('equipment', 'couplerTypeId', v),
              )}
              {ref('wheel_type', t('form.wheels'), (d.equipment.wheelTypeId as string) ?? null, (v) =>
                setDf('equipment', 'wheelTypeId', v),
              )}
              <NumField
                label={t('form.weight', { unit: units.weight.label })}
                min={0}
                decimals
                value={typeof d.equipment.weightG === 'number' ? units.weight.toDisplay(d.equipment.weightG) : null}
                onChange={(v) => setDf('equipment', 'weightG', v == null ? null : units.weight.fromDisplay(v))}
              />
              <NumField
                label={t('form.length', { unit: units.scaleLength.label })}
                min={0}
                decimals
                value={
                  typeof d.equipment.lengthScaleFt === 'number'
                    ? units.scaleLength.toDisplay(d.equipment.lengthScaleFt)
                    : null
                }
                onChange={(v) =>
                  setDf('equipment', 'lengthScaleFt', v == null ? null : units.scaleLength.fromDisplay(v))
                }
              />
              <TextInput
                label={t('form.built')}
                placeholder={t('form.builtPlaceholder')}
                value={(d.equipment.builtLabel as string) ?? ''}
                onChange={(e) => setDf('equipment', 'builtLabel', blankToNull(e.currentTarget.value))}
              />
            </SimpleGrid>
            <Group>
              <Checkbox
                label={t('form.couplersConverted')}
                checked={Boolean(d.equipment.couplersConverted)}
                onChange={(e) => setDf('equipment', 'couplersConverted', e.currentTarget.checked)}
              />
              <Checkbox
                label={t('form.heightChecked')}
                checked={Boolean(d.equipment.couplerHeightChecked)}
                onChange={(e) => setDf('equipment', 'couplerHeightChecked', e.currentTarget.checked)}
              />
              <Checkbox
                label={t('form.resistorWheels')}
                checked={Boolean(d.equipment.resistorWheels)}
                onChange={(e) => setDf('equipment', 'resistorWheels', e.currentTarget.checked)}
              />
            </Group>
          </Section>
        )}

        {sections.includes('structure') && (
          <Section title={t('form.structureTitle')}>
            <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="sm">
              <Select
                label={t('form.buildState')}
                data={options(LABELS.buildState)}
                value={(d.structure.buildState as string) ?? null}
                onChange={(v) => setDf('structure', 'buildState', v)}
                clearable
              />
              <Select
                label={t('form.construction')}
                data={options(LABELS.construction)}
                value={(d.structure.construction as string) ?? null}
                onChange={(v) => setDf('structure', 'construction', v)}
                clearable
              />
              <Select
                label={t('form.parts')}
                data={options(LABELS.partsComplete)}
                value={(d.structure.partsComplete as string) ?? null}
                onChange={(v) => setDf('structure', 'partsComplete', v)}
                clearable
              />
            </SimpleGrid>
            <Checkbox
              label={t('form.lighted')}
              checked={Boolean(d.structure.lighted)}
              onChange={(e) => setDf('structure', 'lighted', e.currentTarget.checked)}
            />
          </Section>
        )}

        {sections.includes('electronics') && (
          <Section title={t('form.electronicsTitle')}>
            <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="sm">
              {ref('electronics_role', t('form.role'), (d.electronics.roleId as string) ?? null, (v) =>
                setDf('electronics', 'roleId', v),
              )}
              <TextInput
                label={t('form.firmware')}
                value={(d.electronics.firmwareVersion as string) ?? ''}
                onChange={(e) => setDf('electronics', 'firmwareVersion', blankToNull(e.currentTarget.value))}
              />
              <TextInput
                label={t('form.hardware')}
                value={(d.electronics.hardwareRevision as string) ?? ''}
                onChange={(e) => setDf('electronics', 'hardwareRevision', blankToNull(e.currentTarget.value))}
              />
            </SimpleGrid>
          </Section>
        )}

        <Divider />
        <Group justify="flex-end">
          <Button
            variant="default"
            component={Link}
            to={item ? `${itemsPath}/${item.id}` : itemsPath}
            onClick={unsaved.allowLeave}
          >
            {t('form.cancel')}
          </Button>
          <Button onClick={save} loading={busy}>
            {item ? t('form.saveChanges') : t('form.addItem')}
          </Button>
        </Group>
      </Stack>
    </InputGuard>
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
  const { t } = useTranslation('items');
  return (
    <TextInput
      label={label}
      placeholder={roadMark ?? 'GATX'}
      description={t('form.markHint')}
      value={value}
      maxLength={6}
      onChange={(e) => onChange(e.currentTarget.value.toUpperCase().replace(/[^A-Z&]/g, ''))}
    />
  );
}
