// A short "new item" form used from inside an order (decided 2026-11-25: items can be
// picked or created inline). It asks only what identifies the item; everything else is
// filled in later on the item's own page. An existing product with the same maker and
// catalog number is reused rather than duplicated. Fields, labels and defaults (the
// default scale from Settings) follow the full item form.
//
// A preorder also asks when it's expected and any deposit paid (2026-12-04, maintainer
// request). The deposit goes back to the order form, which records it as a payment for the
// item's line once the order is saved.
//
// `initial` starts the form from a line read off an invoice (invoice autofill, 2026-12-05).
//
// Track (§13 2026-12-11, T6): asks how it's counted, like the full form. Counted track (a pack
// of pieces or a variety pack) becomes the catalog entry's lot on the Track page, the one
// already there or a new one; the order line then says how many packs. The community catalog
// search fills it from a published entry.
//
// Scan a box (2026-12-17, as on the full form, BoxScan.tsx): the code is kept on the new item as
// its unconfirmed box barcode, the catalog's product for it is offered, or else its prefix fills
// the empty maker, scale and number. Counted track keeps no box barcode, so it has no scan. There
// is no send switch here: the order stays open, and the item page confirms the barcode later.

import { Alert, Button, Group, Modal, SegmentedControl, Select, Stack, Text, TextInput } from '@mantine/core';
import { IconWorldSearch } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, api, inCollection } from '../lib/api.ts';
import type { ItemView, ProductView } from '../lib/items.ts';
import { categoryOptions, STATUS_LABELS } from '../lib/labels.ts';
import { type Category, useReferenceList, useSettings } from '../lib/queries.ts';
import { BoxScanButton, BoxScanNote, useBoxScan } from './BoxScan.tsx';
import { CatalogSearch } from './CatalogSearch.tsx';
import { type FuzzyDate, FuzzyDateInput, InputGuard, type Money, MoneyInput, useInputGuard } from './inputs.tsx';
import { ReferenceSelect } from './ReferenceSelect.tsx';
import {
  contentsBody,
  type TrackShape,
  type TrackShapeError,
  TrackShapeFields,
  trackShapeErrors,
  trackShapeOf,
} from './TrackShapeFields.tsx';

const ROAD_CATEGORIES: Category[] = ['locomotive', 'rolling_stock'];

/** Starting values, e.g. from an invoice line. */
export interface QuickItemInitial {
  category: Category;
  name: string;
  manufacturerId: string | null;
  catalogNumber: string;
  scaleId: string | null;
  roadNameId: string | null;
  roadNumber: string;
  status: 'owned' | 'preordered';
}

export function QuickItemModal({
  opened,
  collectionId,
  acquiredOn,
  defaultStatus,
  currency,
  initial,
  onClose,
  onCreated,
}: {
  opened: boolean;
  collectionId: string;
  /** The order date, used as the item's acquired date. */
  acquiredOn: string;
  defaultStatus: 'owned' | 'preordered';
  /** The order's currency, for a preorder's deposit. */
  currency: string;
  initial?: QuickItemInitial | null;
  onClose: () => void;
  /**
   * depositMinor: a preorder's deposit, to record on the order once it is saved. lot: counted
   * track, whose order line counts packs. created: false for a lot that was already there (an
   * order that is cancelled must not trash it).
   */
  onCreated: (
    itemId: string,
    extra: { depositMinor: number | null; lot: boolean; created: boolean; label: string },
  ) => void;
}) {
  const { t } = useTranslation(['items', 'common']);
  const guard = useInputGuard();
  const queryClient = useQueryClient();
  const settings = useSettings(collectionId);
  const defaultScale = settings.data?.settings['items.default_scale_id'] ?? null;
  const trackSystems = useReferenceList(collectionId, 'track_system');
  const [category, setCategory] = useState<Category>('rolling_stock');
  const [manufacturerId, setManufacturerId] = useState<string | null>(null);
  const [productLineId, setProductLineId] = useState<string | null>(null);
  const [trackSystemId, setTrackSystemId] = useState<string | null>(null);
  const [catalogNumber, setCatalogNumber] = useState('');
  const [name, setName] = useState('');
  const [scaleId, setScaleId] = useState<string | null>(defaultScale);
  const [roadNameId, setRoadNameId] = useState<string | null>(null);
  const [roadNumber, setRoadNumber] = useState('');
  const [status, setStatus] = useState<'owned' | 'preordered'>(defaultStatus);
  const [eta, setEta] = useState<FuzzyDate | null>(null);
  const [deposit, setDeposit] = useState<Money | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shape, setShape] = useState<TrackShape>(() => trackShapeOf(null, 'lot'));
  const [shapeErrors, setShapeErrors] = useState<Record<string, TrackShapeError>>({});
  /** A catalog entry picked from the community catalog search, used as it is. */
  const [picked, setPicked] = useState<ProductView | null>(null);
  const [catalogOpen, setCatalogOpen] = useState(false);
  /** Bumped whenever the dialog is closed or cleared, so a late reply can't fill the next one. */
  const session = useRef(0);
  /** A save is writing: the dialog stays open until it settles, so the order hears of the result. */
  const [writing, setWriting] = useState(false);
  const lot = category === 'track' && shape.kind !== 'single';
  const lookupOn = !!settings.data?.install?.catalogLookup;
  /** The catalog search opened for a scanned code (searched straight away). */
  const [catalogSearchFor, setCatalogSearchFor] = useState<string | null>(null);
  const scan = useBoxScan({
    collectionId,
    lookupOn,
    fields: { manufacturerId, scaleId, catalogNumber },
    setFields: (patch) => {
      if (patch.manufacturerId !== undefined) {
        setManufacturerId(patch.manufacturerId);
        setProductLineId(null);
        // As when the maker is picked by hand: a track system from another maker no longer fits.
        if (trackSystems.data?.find((ts) => ts.id === trackSystemId)?.manufacturerId !== patch.manufacturerId)
          setTrackSystemId(null);
      }
      if (patch.scaleId !== undefined) setScaleId(patch.scaleId);
      if (patch.catalogNumber !== undefined) setCatalogNumber(patch.catalogNumber);
    },
    defaultScale,
    onCatalogHit: (code) => {
      setCatalogSearchFor(code);
      setCatalogOpen(true);
    },
  });

  // Settings may arrive after the dialog first renders; start at the default scale then.
  useEffect(() => {
    if (opened) setScaleId(initial?.scaleId ?? defaultScale);
  }, [opened, defaultScale, initial]);

  // Opened from an invoice line: start from what it says.
  useEffect(() => {
    if (!opened || !initial) return;
    setCategory(initial.category);
    setName(initial.name);
    setManufacturerId(initial.manufacturerId);
    setCatalogNumber(initial.catalogNumber);
    setRoadNameId(initial.roadNameId);
    setRoadNumber(initial.roadNumber);
    setStatus(initial.status);
  }, [opened, initial]);

  const reset = () => {
    session.current++;
    setBusy(false);
    setManufacturerId(null);
    setProductLineId(null);
    setTrackSystemId(null);
    setCatalogNumber('');
    setName('');
    setRoadNameId(null);
    setRoadNumber('');
    setStatus(defaultStatus);
    setEta(null);
    setDeposit(null);
    setError(null);
    setShape(trackShapeOf(null, 'lot'));
    setShapeErrors({});
    setPicked(null);
    scan.forget();
  };

  const pick = (prod: ProductView) => {
    setPicked(prod);
    scan.keepFields();
    setCategory(prod.category as Category);
    setName(prod.name);
    setManufacturerId(prod.manufacturerId);
    setCatalogNumber(prod.catalogNumberRaw ?? '');
    setScaleId(prod.scaleId);
    setTrackSystemId(prod.trackSystemId);
    if (prod.category === 'track') setShape((s) => trackShapeOf(prod, s.kind === 'single' ? 'unit' : 'lot'));
    setCatalogOpen(false);
  };

  const save = async () => {
    if (guard.blocked()) return;
    // What the order line shows until its item list has caught up (review of 1908eec): the
    // catalog entry's own name when one is used (review of 32a56e1).
    let entryName: string | null = picked?.name ?? null;
    const label = () => [entryName ?? name.trim(), catalogNumber.trim()].filter(Boolean).join(' · ');
    // A reply that comes after the dialog was closed must not fill the next one (review of d9b6df3).
    const mine = session.current;
    const gone = () => session.current !== mine;
    const catalog = catalogNumber.trim();
    if (!picked && !manufacturerId && !catalog && !name.trim()) {
      setError(t('quick.needName'));
      return;
    }
    const wrong = lot && !picked ? trackShapeErrors(shape) : {};
    setShapeErrors(wrong);
    if (Object.keys(wrong).length > 0) return;
    setBusy(true);
    setError(null);
    try {
      let productId: string | null = picked?.id ?? null;
      if (!productId && manufacturerId && catalog) {
        const found = await api<{ items: ProductView[] }>(
          inCollection(
            collectionId,
            `/products?manufacturerId=${manufacturerId}&catalogNumber=${encodeURIComponent(catalog)}`,
          ),
        );
        if (gone()) return;
        const match = found.items.find((p) => p.category === category) ?? null;
        if (match && lot) {
          // Its pack size and contents are what the Track page counts by: show them and let the
          // user add it as it is, rather than ignoring what was typed (Codex review of e3d4e64).
          // The list leaves contents out, so the entry itself is read (review of bc37015).
          const full = await api<ProductView>(inCollection(collectionId, `/products/${match.id}`));
          if (gone()) return;
          pick(full);
          setError(t('quick.trackEntryFound'));
          return;
        }
        productId = match?.id ?? null;
        if (match) entryName = match.name;
      }
      // From here on something is saved: no closing until it settles (review of 424768f).
      setWriting(true);
      const productFields = {
        category,
        name: name.trim(),
        manufacturerId,
        productLineId: manufacturerId && category !== 'track' ? productLineId : null,
        trackSystemId: category === 'track' ? trackSystemId : null,
        catalogNumber: catalog || null,
        scaleId,
        factoryRoadNameId: ROAD_CATEGORIES.includes(category) ? roadNameId : null,
        factoryRoadNumber: ROAD_CATEGORIES.includes(category) ? roadNumber.trim() || null : null,
      };
      if (lot) {
        if (!productId && !name.trim()) {
          setError(t('quick.needModel'));
          return;
        }
        // Counted track always has a catalog entry; a new one, its contents and its lot are made
        // in one request, so a failure leaves nothing half-made.
        const { category: _track, ...fields } = productFields;
        const made = await api<{ lot: ItemView; created: boolean }>(inCollection(collectionId, '/track/lots'), {
          method: 'POST',
          body: productId
            ? { productId }
            : {
                // A variety pack is counted in whole packs: 1 "piece" per pack.
                product: { ...fields, piecesPerPack: shape.kind === 'variety' ? 1 : shape.piecesPerPack },
                ...(shape.kind === 'variety' ? { contents: contentsBody(shape.contents) } : {}),
              },
        });
        reset();
        onCreated(made.lot.id, { depositMinor: null, lot: true, created: made.created, label: label() });
        // Lists refresh in the background: the order has its line already (review of 068f46d).
        for (const key of ['items', 'track', 'products'])
          void queryClient.invalidateQueries({ queryKey: [collectionId, key] });
        return;
      }
      if (!productId && (manufacturerId || catalog)) {
        if (!name.trim()) {
          setError(t('quick.needModel'));
          return;
        }
        productId = (
          await api<{ product: ProductView }>(inCollection(collectionId, '/products'), {
            method: 'POST',
            body: productFields,
          })
        ).product.id;
      }
      const created = await api<ItemView>(inCollection(collectionId, '/items'), {
        method: 'POST',
        body: {
          ...(productId ? { productId } : { category, name: name.trim() }),
          status,
          ...(scan.boxBarcode ? { boxBarcode: scan.boxBarcode } : {}),
          acquired: status === 'owned' ? { on: acquiredOn, precision: 'day' } : null,
          ...(status === 'preordered' && eta ? { eta } : {}),
        },
      });
      const depositMinor = status === 'preordered' && deposit ? deposit.amountMinor : null;
      reset();
      onCreated(created.id, { depositMinor, lot: false, created: true, label: label() });
      void queryClient.invalidateQueries({ queryKey: [collectionId, 'items'] });
    } catch (err) {
      if (!gone()) setError(err instanceof ApiError ? err.message : t('quick.addFailed'));
    } finally {
      setWriting(false);
      if (!gone()) setBusy(false);
    }
  };

  return (
    <InputGuard value={guard}>
      <Modal
        opened={opened}
        onClose={() => {
          if (writing) return;
          reset();
          onClose();
        }}
        title={t('quick.title')}
      >
        <Stack>
          {!picked && (lookupOn || !lot) && (
            <Group justify="flex-end" gap="xs">
              {!lot && <BoxScanButton scan={scan} />}
              {lookupOn && (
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
          {!lot && <BoxScanNote scan={scan} />}
          {catalogOpen && (
            <CatalogSearch
              collectionId={collectionId}
              initial={catalogSearchFor ?? catalogNumber}
              searchNow={catalogSearchFor !== null}
              onClose={() => setCatalogOpen(false)}
              onPick={pick}
            />
          )}
          {picked && (
            <Alert color="rtgreen">
              <Group justify="space-between">
                <Text size="sm">{t('form.usingEntry', { name: picked.name })}</Text>
                <Button size="xs" variant="subtle" onClick={() => setPicked(null)}>
                  {t('form.dontUse')}
                </Button>
              </Group>
            </Alert>
          )}
          <fieldset disabled={picked !== null} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
            <Stack>
              <Group grow align="flex-start">
                <Select
                  label={t('form.category')}
                  data={categoryOptions()}
                  value={category}
                  allowDeselect={false}
                  onChange={(v) => setCategory((v ?? 'rolling_stock') as Category)}
                />
                <TextInput
                  label={t('form.name')}
                  placeholder={t('form.namePlaceholder')}
                  value={name}
                  onChange={(e) => setName(e.currentTarget.value)}
                />
              </Group>
              <Group grow align="flex-start">
                <ReferenceSelect
                  collectionId={collectionId}
                  kind="manufacturer"
                  label={t('form.manufacturer')}
                  mine
                  category={category}
                  value={manufacturerId}
                  onChange={(v) => {
                    setManufacturerId(v);
                    setProductLineId(null);
                    // A track system from another maker no longer fits.
                    if (trackSystems.data?.find((ts) => ts.id === trackSystemId)?.manufacturerId !== v)
                      setTrackSystemId(null);
                  }}
                />
                <TextInput
                  label={t('form.catalogNumber')}
                  placeholder={t('form.catalogPlaceholder')}
                  value={catalogNumber}
                  onChange={(e) => setCatalogNumber(e.currentTarget.value)}
                />
              </Group>
              <Group grow align="flex-start">
                <ReferenceSelect
                  collectionId={collectionId}
                  kind="scale"
                  label={t('form.scale')}
                  creatable={false}
                  value={scaleId}
                  onChange={setScaleId}
                />
                {category === 'track' ? (
                  <ReferenceSelect
                    collectionId={collectionId}
                    kind="track_system"
                    label={t('form.trackSystem')}
                    placeholder={t('form.trackSystemPlaceholder')}
                    manufacturerId={manufacturerId}
                    value={trackSystemId}
                    onChange={(v) => {
                      // Picking a system fills in its maker (Unitrack → Kato).
                      setTrackSystemId(v);
                      const maker = trackSystems.data?.find((ts) => ts.id === v)?.manufacturerId as string | undefined;
                      if (maker) setManufacturerId(maker);
                    }}
                  />
                ) : (
                  <ReferenceSelect
                    collectionId={collectionId}
                    kind="product_line"
                    label={t('form.productLine')}
                    manufacturerId={manufacturerId}
                    disabled={!manufacturerId}
                    placeholder={manufacturerId ? undefined : t('form.pickMakerFirst')}
                    value={productLineId}
                    onChange={setProductLineId}
                  />
                )}
              </Group>
              {ROAD_CATEGORIES.includes(category) && (
                <Group grow align="flex-start">
                  <ReferenceSelect
                    collectionId={collectionId}
                    kind="road_name"
                    label={t('form.roadAsMade')}
                    mine
                    value={roadNameId}
                    onChange={setRoadNameId}
                  />
                  <TextInput
                    label={t('quick.roadNumber')}
                    value={roadNumber}
                    onChange={(e) => setRoadNumber(e.currentTarget.value)}
                  />
                </Group>
              )}
            </Stack>
          </fieldset>
          {category === 'track' && (
            <TrackShapeFields
              collectionId={collectionId}
              value={shape}
              onChange={setShape}
              canChooseSingle
              productId={picked?.id ?? null}
              locked={picked !== null}
              errors={shapeErrors}
            />
          )}
          {!lot && (
            <SegmentedControl
              aria-label={t('form.status')}
              data={[
                { value: 'owned', label: STATUS_LABELS.owned },
                { value: 'preordered', label: STATUS_LABELS.preordered },
              ]}
              value={status}
              onChange={(v) => setStatus(v as 'owned' | 'preordered')}
            />
          )}
          {!lot && status === 'preordered' && (
            <>
              <FuzzyDateInput label={t('quick.expectedBy')} value={eta} onChange={setEta} />
              <MoneyInput
                label={t('quick.deposit')}
                placeholder={t('quick.noDeposit')}
                currency={currency}
                value={deposit}
                onChange={setDeposit}
                maw={240}
              />
            </>
          )}
          <Text size="xs" c="dimmed">
            {t('quick.later')}
          </Text>
          {error && (
            <Text c="red" size="sm">
              {error}
            </Text>
          )}
          <Group justify="flex-end">
            <Button
              variant="default"
              disabled={writing}
              onClick={() => {
                reset();
                onClose();
              }}
            >
              {t('common:cancel')}
            </Button>
            <Button loading={busy} onClick={save}>
              {t('quick.add')}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </InputGuard>
  );
}
