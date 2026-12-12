// New set (decided 2026-11-27): a starter set or any box mixing locomotives, cars, track
// and a power pack. One row per thing in the box. The contents are remembered on the set's
// product, so adding the same manufacturer + catalog number again fills them in. Track rows
// go to the Track page when the set is owned; the price is split by each row's cost share
// (a locomotive counts as 3 by default).
//
// A preordered set asks when it's expected and any deposit, like a single preorder
// (2026-12-05, maintainer request). Inside an order the deposit goes back to the order form;
// on its own page an expected price starts an open order for it, as on the item form.

import {
  Alert,
  Anchor,
  Button,
  Group,
  NumberInput,
  Paper,
  SegmentedControl,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { IconInfoCircle } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';
import {
  type FuzzyDate,
  FuzzyDateInput,
  InputGuard,
  type Money,
  MoneyInput,
  useInputGuard,
} from '../components/inputs.tsx';
import { Loading } from '../components/Loading.tsx';
import { ReferenceSelect } from '../components/ReferenceSelect.tsx';
import {
  newSetRow as newRow,
  type SetRow as Row,
  rowsToContents,
  SetRowsEditor,
  setRowWeight as weightFor,
} from '../components/SetRows.tsx';
import { ApiError, api, inCollection } from '../lib/api.ts';
import { todayLocal } from '../lib/dates.ts';
import { CATEGORY_LABELS, STATUS_LABELS } from '../lib/labels.ts';
import { usePageTitle } from '../lib/page-title.ts';
import { type Category, useSettings } from '../lib/queries.ts';

interface SavedSet {
  id: string;
  name: string;
  contents: { childProductId: string; quantity: number; childName: string; childCategory: Category }[];
}

export function NewSetPage() {
  const { collectionId = '' } = useParams();
  const { t } = useTranslation('items');
  usePageTitle(t('newSet.title'));
  const navigate = useNavigate();
  return (
    <Stack maw={900} gap="md" pb={96}>
      <div>
        <Title order={2}>{t('newSet.title')}</Title>
        <Text size="sm" c="dimmed">
          <Trans
            t={t}
            i18nKey="newSet.intro"
            components={{ link: <Anchor component={Link} to={`/c/${collectionId}/track`} /> }}
          />
        </Text>
      </div>
      <SetForm
        collectionId={collectionId}
        onSaved={(packId) => navigate(`/c/${collectionId}/items/${packId}`)}
        onCancel={() => navigate(`/c/${collectionId}/items`)}
      />
    </Stack>
  );
}

/** Starting values, e.g. from an invoice line (invoice autofill "As set", 2026-12-05). */
export interface SetInitial {
  manufacturerId: string | null;
  catalogNumber: string;
  name: string;
  scaleId: string | null;
  /** How many pieces the name says ("5-Car"): starts one row of that many. */
  pieces: number | null;
  /** The pieces are locomotives (a locomotive multi-pack), else rolling stock. */
  locomotives: boolean;
}

/** currency: the order's, for a preorder's deposit. */
type OrderContext = {
  acquiredOn: string;
  defaultStatus: 'owned' | 'preordered';
  currency: string;
  initial?: SetInitial;
};
/** depositMinor: a preorder's deposit, for the order form to record once the order is saved. */
type OnSaved = (packId: string, extra: { depositMinor: number | null }) => void;

/**
 * The set form, on its own page or inside an order (`order` given): there the order's
 * date is the acquired date and the order line holds the price.
 */
export function SetForm({
  collectionId,
  order,
  onSaved,
  onCancel,
}: {
  collectionId: string;
  order?: OrderContext;
  onSaved: OnSaved;
  onCancel: () => void;
}) {
  const settings = useSettings(collectionId);
  if (!settings.data) return <Loading />;
  return (
    <SetFormFields
      collectionId={collectionId}
      currency={settings.data.collection.baseCurrency}
      defaultScale={settings.data.settings['items.default_scale_id'] ?? null}
      order={order}
      onSaved={onSaved}
      onCancel={onCancel}
    />
  );
}

function SetFormFields({
  collectionId,
  currency,
  defaultScale,
  order,
  onSaved,
  onCancel,
}: {
  collectionId: string;
  currency: string;
  defaultScale: string | null;
  order?: OrderContext;
  onSaved: OnSaved;
  onCancel: () => void;
}) {
  const { t } = useTranslation('items');
  const guard = useInputGuard();
  const queryClient = useQueryClient();
  const initial = order?.initial;
  const [manufacturerId, setManufacturerId] = useState<string | null>(initial?.manufacturerId ?? null);
  const [catalogNumber, setCatalogNumber] = useState(initial?.catalogNumber ?? '');
  const [name, setName] = useState(initial?.name ?? '');
  const [scaleId, setScaleId] = useState<string | null>(initial?.scaleId ?? defaultScale);
  const [status, setStatus] = useState<'owned' | 'preordered' | 'wishlist'>(order?.defaultStatus ?? 'owned');
  const [acquired, setAcquired] = useState<FuzzyDate | null>({
    on: order?.acquiredOn ?? todayLocal(),
    precision: 'day',
  });
  const [price, setPrice] = useState<Money | null>(null);
  const [eta, setEta] = useState<FuzzyDate | null>(null);
  const [deposit, setDeposit] = useState<Money | null>(null);
  const [retailerId, setRetailerId] = useState<string | null>(null);
  const [orderNumber, setOrderNumber] = useState('');
  // "5-Car Passenger Set" starts one row of 5 cars; otherwise a locomotive and a car.
  const [rows, setRows] = useState<Row[]>(() =>
    initial?.pieces
      ? [{ ...newRow(initial.locomotives ? 'locomotive' : 'rolling_stock'), quantity: initial.pieces }]
      : [newRow('locomotive'), newRow('rolling_stock')],
  );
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

  const save = async () => {
    if (guard.blocked()) return;
    setError(null);
    if (!saved && !name.trim()) {
      setError(t('newSet.needName'));
      return;
    }
    const filled = rows.filter((r) => r.name.trim());
    if (!saved && filled.length === 0) {
      setError(t('newSet.needContents'));
      return;
    }
    const preorder = status === 'preordered';
    // On its own page a preorder's price is the expected price of a new open order (like the
    // item form): the deposit and seller need that order to go on.
    if (preorder && !order && !price && (deposit || retailerId || orderNumber.trim())) {
      setError(t('form.preorderNeedsPrice'));
      return;
    }
    setBusy(true);
    try {
      const item = {
        status,
        acquired: status === 'owned' ? acquired : null,
        pricePaid: status === 'owned' && !order ? price : null,
        ...(preorder && eta ? { eta } : {}),
      };
      const body = saved
        ? { productId: saved.id, costWeights: savedWeights, item }
        : {
            product: { name: name.trim(), manufacturerId, catalogNumber: catalogNumber.trim() || null, scaleId },
            contents: rowsToContents(filled),
            item,
          };
      const res = await api<{ pack: { id: string } }>(inCollection(collectionId, '/items/sets'), {
        method: 'POST',
        body,
      });
      if (preorder && !order && price) {
        await api(inCollection(collectionId, `/items/${res.pack.id}/preorder-order`), {
          method: 'POST',
          body: {
            retailerId,
            orderNumber: orderNumber.trim() || null,
            price,
            depositMinor: deposit?.amountMinor ?? null,
          },
        });
      }
      await queryClient.invalidateQueries({ queryKey: [collectionId] });
      onSaved(res.pack.id, { depositMinor: preorder && order && deposit ? deposit.amountMinor : null });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('newSet.saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  const nonTrack = saved?.contents.filter((c) => c.childCategory !== 'track') ?? [];

  return (
    <InputGuard value={guard}>
      <Stack gap="md">
        <Paper withBorder p="md" radius="md">
          <Stack gap="sm">
            <Title order={4}>{t('newSet.theSet')}</Title>
            <Group grow align="flex-start">
              <ReferenceSelect
                collectionId={collectionId}
                kind="manufacturer"
                label={t('newSet.manufacturer')}
                mine
                value={manufacturerId}
                onChange={setManufacturerId}
              />
              <TextInput
                label={t('newSet.catalog')}
                placeholder={t('newSet.catalogPlaceholder')}
                value={catalogNumber}
                onChange={(e) => setCatalogNumber(e.currentTarget.value)}
              />
            </Group>
            {saved ? (
              <Alert color="rtgreen" icon={<IconInfoCircle size={18} />}>
                <Trans t={t} i18nKey="newSet.found" values={{ name: saved.name }} components={{ b: <b /> }} />
              </Alert>
            ) : (
              <Group grow align="flex-start">
                <TextInput
                  label={t('newSet.name')}
                  placeholder={t('newSet.namePlaceholder')}
                  value={name}
                  onChange={(e) => setName(e.currentTarget.value)}
                />
                <ReferenceSelect
                  collectionId={collectionId}
                  kind="scale"
                  label={t('newSet.scale')}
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
            <Title order={4}>{order ? t('newSet.status') : t('newSet.statusPrice')}</Title>
            <SegmentedControl
              aria-label={t('newSet.status')}
              data={[
                { value: 'owned', label: STATUS_LABELS.owned },
                { value: 'preordered', label: STATUS_LABELS.preordered },
                ...(order ? [] : [{ value: 'wishlist', label: STATUS_LABELS.wishlist }]),
              ]}
              value={status}
              onChange={(v) => setStatus(v as typeof status)}
              style={{ alignSelf: 'flex-start' }}
            />
            {status === 'owned' && !order && (
              <Group grow align="flex-start">
                <FuzzyDateInput label={t('newSet.acquired')} value={acquired} onChange={setAcquired} />
                <MoneyInput
                  label={t('newSet.price')}
                  description={t('newSet.priceHint')}
                  currency={currency}
                  value={price}
                  onChange={setPrice}
                />
              </Group>
            )}
            {status === 'preordered' && (
              <SimpleGrid cols={{ base: 1, sm: 2 }}>
                <FuzzyDateInput label={t('quick.expectedBy')} value={eta} onChange={setEta} />
                {order ? (
                  <MoneyInput
                    label={t('quick.deposit')}
                    placeholder={t('quick.noDeposit')}
                    currency={order.currency}
                    value={deposit}
                    onChange={setDeposit}
                  />
                ) : (
                  <>
                    <MoneyInput
                      label={t('form.preorderPrice')}
                      description={t('form.preorderPriceHint')}
                      currency={currency}
                      value={price}
                      onChange={setPrice}
                    />
                    <MoneyInput
                      label={t('form.preorderDeposit')}
                      description={t('form.preorderDepositHint')}
                      currency={currency}
                      value={deposit}
                      onChange={setDeposit}
                    />
                    <ReferenceSelect
                      collectionId={collectionId}
                      kind="retailer"
                      label={t('form.preorderSeller')}
                      value={retailerId}
                      onChange={setRetailerId}
                    />
                    <TextInput
                      label={t('form.preorderNumber')}
                      value={orderNumber}
                      onChange={(e) => setOrderNumber(e.currentTarget.value)}
                    />
                  </>
                )}
              </SimpleGrid>
            )}
          </Stack>
        </Paper>

        <Paper withBorder p="md" radius="md">
          <Stack gap="sm">
            <div>
              <Title order={4}>{t('newSet.whatsIn')}</Title>
              <Text size="sm" c="dimmed">
                {status === 'owned' ? t('newSet.splitNow') : t('newSet.splitLater')}
              </Text>
            </div>
            {saved ? (
              <Stack gap={6}>
                {saved.contents.map((c) => {
                  const k = nonTrack.indexOf(c);
                  return (
                    <Group key={c.childProductId} justify="space-between" wrap="nowrap">
                      <Text size="sm">
                        {t('newSet.line', { count: c.quantity, name: c.childName })}{' '}
                        <Text span size="xs" c="dimmed">
                          {CATEGORY_LABELS[c.childCategory]}
                        </Text>
                      </Text>
                      {c.childCategory === 'track' ? (
                        <Text size="xs" c="dimmed">
                          {t('newSet.toTrack')}
                        </Text>
                      ) : (
                        <NumberInput
                          aria-label={t('newSet.costShare')}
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
              <SetRowsEditor collectionId={collectionId} rows={rows} setRows={setRows} />
            )}
          </Stack>
        </Paper>

        {error && (
          <Text c="red" size="sm">
            {error}
          </Text>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onCancel}>
            {t('newSet.cancel')}
          </Button>
          <Button loading={busy} onClick={save}>
            {order ? t('newSet.addToOrder') : t('newSet.save')}
          </Button>
        </Group>
      </Stack>
    </InputGuard>
  );
}
