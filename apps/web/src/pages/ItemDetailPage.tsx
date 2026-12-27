// Item page (roadmap 1.18–1.19): a read view with an Edit button (decided 2026-11-24).
// Shows "as delivered" next to "as it is now", the details for its category, its cost, and
// one history list of status changes, delivery-date slips and modifications.

import {
  Alert,
  Anchor,
  Badge,
  Button,
  Checkbox,
  Group,
  Menu,
  Modal,
  Paper,
  Select,
  SimpleGrid,
  Stack,
  Text,
  Textarea,
  TextInput,
  Timeline,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { MODIFICATION_KINDS } from '@railtally/shared';
import {
  IconArrowBackUp,
  IconArrowsExchange,
  IconCash,
  IconCheck,
  IconChevronDown,
  IconEdit,
  IconPackageImport,
  IconPencilBolt,
  IconStack2,
  IconTransfer,
  IconTrash,
} from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { Attachments } from '../components/Attachments.tsx';
import { BoxBarcode } from '../components/BoxBarcode.tsx';
import { CatalogCard, type CatalogCardView } from '../components/CatalogCard.tsx';
import { Card, Fact } from '../components/Facts.tsx';
import { ItemMounts, mountActions, useItemMounts } from '../components/ItemMounts.tsx';
import { useItemOwners } from '../components/ItemOwners.tsx';
import {
  type FuzzyDate,
  FuzzyDateInput,
  InputGuard,
  type Money,
  MoneyInput,
  useInputGuard,
} from '../components/inputs.tsx';
import { LoadError } from '../components/LoadError.tsx';
import { Loading } from '../components/Loading.tsx';
import { PreorderHistoryModal } from '../components/PreorderHistoryModal.tsx';
import { ReceiveModal } from '../components/ReceiveModal.tsx';
import { ReferenceSelect } from '../components/ReferenceSelect.tsx';
import { SellModal } from '../components/SellModal.tsx';
import { ServiceCard } from '../components/ServiceCard.tsx';
import { SetContents } from '../components/SetContents.tsx';
import { TransferModal } from '../components/TransferModal.tsx';
import { TrashItemModal } from '../components/TrashItemModal.tsx';
import { ValueCard } from '../components/ValueCard.tsx';
import i18n, { labelMap } from '../i18n/index.ts';
import { ApiError, api, inCollection } from '../lib/api.ts';
import { useCollections } from '../lib/auth.ts';
import { conditionLabel } from '../lib/condition.ts';
import { todayLocal } from '../lib/dates.ts';
import {
  fuzzyDateLabel,
  type HistoryEntry,
  type ItemCost,
  type ItemPurchase,
  type ItemSale,
  type ItemView,
  LABELS,
  type Modification,
  NEXT_STATUSES,
  PRIORITY_LABELS,
  type ProductView,
} from '../lib/items.ts';
import { CATEGORY_LABELS, CATEGORY_PLURALS, CATEGORY_SLUGS, STATUS_COLORS, STATUS_LABELS } from '../lib/labels.ts';
import { RESTORE_STATE, recalledList, viewSearchFor } from '../lib/list-return.ts';
import { formatMoney } from '../lib/money.ts';
import { useOrder } from '../lib/orders.ts';
import { usePageTitle } from '../lib/page-title.ts';
import { type Status, useReferenceList, useSettings } from '../lib/queries.ts';
import { showMeasure, useUnits } from '../lib/units.ts';

const MOD_LABELS: Record<(typeof MODIFICATION_KINDS)[number], string> = labelMap(
  'labels:modification',
  MODIFICATION_KINDS,
);

const FIELD_LABELS = labelMap('items:detail.field', [
  'current_road_name_id',
  'current_road_number',
  'current_paint_scheme_id',
  'is_weathered',
  'condition_grade',
]) as Record<string, string>;

function useNames(collectionId: string, kind: string) {
  const list = useReferenceList(collectionId, kind, { hidden: true });
  return (id: string | null | undefined) => (id ? (list.data?.find((r) => r.id === id)?.name ?? '…') : null);
}

// Quarters read "Q3 2026" (they once showed as their first month).
const dateText = fuzzyDateLabel;

export function ItemDetailPage() {
  const { collectionId = '', itemId = '' } = useParams();
  const { t } = useTranslation(['items', 'common']);
  const navigate = useNavigate();
  const routeLocation = useLocation();
  // Added from a box scan with "Send to the community catalog" on (ItemFormPage).
  const offerSend = (routeLocation.state as { offerSend?: boolean } | null)?.offerSend === true;
  const queryClient = useQueryClient();
  const settings = useSettings(collectionId);
  const units = useUnits(collectionId);
  const owners = useItemOwners(collectionId);
  const item = useQuery({
    queryKey: [collectionId, 'item', itemId],
    queryFn: () => api<ItemView>(inCollection(collectionId, `/items/${itemId}`)),
  });
  const product = useQuery({
    queryKey: [collectionId, 'product', item.data?.productId],
    queryFn: () => api<ProductView>(inCollection(collectionId, `/products/${item.data?.productId}`)),
    enabled: Boolean(item.data?.productId),
  });
  // "#14 of State Cars": the places its catalog entry fills (series checklists, SR3).
  const inSeries = useQuery({
    queryKey: [collectionId, 'reference', 'series', 'of-product', item.data?.productId],
    queryFn: async () =>
      (
        await api<{ series: { seriesId: string; seriesName: string; number: string | null; label: string }[] }>(
          inCollection(collectionId, `/products/${item.data?.productId}/series`),
        )
      ).series,
    enabled: Boolean(item.data?.productId),
  });
  const history = useQuery({
    queryKey: [collectionId, 'item', itemId, 'history'],
    queryFn: () =>
      api<{ entries: HistoryEntry[]; undo: { eventId: string; to: Status } | null }>(
        inCollection(collectionId, `/items/${itemId}/history`),
      ),
  });
  const mods = useQuery({
    queryKey: [collectionId, 'item', itemId, 'modifications'],
    queryFn: async () =>
      (await api<{ modifications: Modification[] }>(inCollection(collectionId, `/items/${itemId}/modifications`)))
        .modifications,
  });
  const cost = useQuery({
    queryKey: [collectionId, 'item', itemId, 'cost'],
    queryFn: () => api<ItemCost>(inCollection(collectionId, `/items/${itemId}/cost`)),
  });
  const purchase = useQuery({
    queryKey: [collectionId, 'item', itemId, 'purchase'],
    queryFn: async () =>
      (await api<{ purchase: ItemPurchase | null }>(inCollection(collectionId, `/items/${itemId}/purchase`))).purchase,
  });
  const road = useNames(collectionId, 'road_name');
  const maker = useNames(collectionId, 'manufacturer');
  const scale = useNames(collectionId, 'scale');
  const location = useNames(collectionId, 'location');
  const tag = useNames(collectionId, 'tag');
  const packaging = useNames(collectionId, 'packaging_type');
  const coupler = useNames(collectionId, 'coupler_type');
  const wheel = useNames(collectionId, 'wheel_type');
  const carType = useNames(collectionId, 'car_type');
  const decoder = useNames(collectionId, 'decoder_model');
  const [dialog, setDialog] = useState<
    'status' | 'mod' | 'delete' | 'receive' | 'sell' | 'transfer' | 'preorder' | null
  >(null);
  const sale = useQuery({
    queryKey: [collectionId, 'item', itemId, 'sale'],
    queryFn: async () =>
      (await api<{ sale: ItemSale | null }>(inCollection(collectionId, `/items/${itemId}/sale`))).sale,
  });
  const purchaseOrder = useOrder(collectionId, purchase.data?.orderId);
  const eta = useQuery({
    queryKey: [collectionId, 'item', itemId, 'eta'],
    queryFn: () =>
      api<{ timing: 'upcoming' | 'due' | 'late' | null; suggestion: EtaSuggestion | null }>(
        inCollection(collectionId, `/items/${itemId}/eta`),
      ),
    enabled: item.data?.status === 'preordered',
  });
  const parentSet = useQuery({
    queryKey: [collectionId, 'item', item.data?.partOfItemId],
    queryFn: () => api<ItemView>(inCollection(collectionId, `/items/${item.data?.partOfItemId}`)),
    enabled: Boolean(item.data?.partOfItemId),
  });
  const parentProduct = useQuery({
    queryKey: [collectionId, 'product', parentSet.data?.productId],
    queryFn: () => api<ProductView>(inCollection(collectionId, `/products/${parentSet.data?.productId}`)),
    enabled: Boolean(parentSet.data?.productId),
  });
  const role = useCollections(true).data?.find((c) => c.id === collectionId)?.role;
  const mounts = useItemMounts(collectionId, itemId);
  const [mountPick, setMountPick] = useState<'cars' | 'loads' | null>(null);
  // A draft with a scanned box (Show mode purchases, 2026-12-17): ticked, approving also confirms
  // the barcode as the product's and opens the Send dialog. Off until ticked: the tick is the
  // user's confirmation (CLAUDE.md 3.5), so it holds the exact item, product and code it was given
  // for: another item's page never inherits it (Codex adversarial review of 2911f93). `sendNow`:
  // the item approved that way, whose Send dialog opens once.
  const [sendOnApprove, setSendOnApprove] = useState<string | null>(null);
  const [sendNow, setSendNow] = useState<string | null>(null);
  const [approving, setApproving] = useState(false);
  const draftData = item.data;
  const approveSendKey = draftData ? `${draftData.id}|${draftData.productId}|${draftData.boxBarcode}` : null;
  // Whether the product could be sent now (the item page's catalog card says the same).
  const sendCard = useQuery({
    queryKey: [collectionId, 'product', draftData?.productId, 'catalog'],
    queryFn: () => api<CatalogCardView>(inCollection(collectionId, `/products/${draftData?.productId}/catalog`)),
    enabled:
      draftData?.status === 'draft' &&
      !!draftData.boxBarcode &&
      !!draftData.productId &&
      !!settings.data?.install.catalogLookup &&
      !!settings.data?.install.catalogSubmit,
  });

  // The item's own name, or its product's once that has loaded. A product that failed to load
  // doesn't hold the title back: the page shows the item without it.
  const named = item.data && (!item.data.productId || product.data || product.isError);
  usePageTitle(
    item.isError
      ? t('common:loadFailed.pageTitle')
      : item.data && named
        ? (item.data.name ?? product.data?.name ?? t(`detail.unnamed.${item.data.category}`))
        : null,
  );
  if (item.isError) return <LoadError error={item.error} retry={() => item.refetch()} />;
  // Only when there's nothing to show: a failed background refresh keeps the page and any open
  // dialog as they are (Codex Z4).
  if (settings.isError && !settings.data) return <LoadError error={settings.error} retry={() => settings.refetch()} />;
  if (!item.data || !settings.data) return <Loading />;
  const i = item.data;
  const p = product.data;
  const scaleSetting = settings.data.settings['display.condition_scale'];
  const title = i.name ?? p?.name ?? t(`detail.unnamed.${i.category}`);
  const refresh = () => queryClient.invalidateQueries({ queryKey: [collectionId] });
  // A draft (from a show, Claude or an import) becomes part of the collection.
  const install = settings.data.install;
  // Only for a product of your own (the catalog's are already there), with both catalog switches on.
  const sendable = sendCard.data;
  // Not for a set or counted track, whose page has no box barcode panel to confirm it on later
  // (Antigravity review of 2911f93), nor a product the catalog already has (Link instead).
  const canSendOnApprove =
    !!sendable &&
    sendable.source === 'local' &&
    sendable.state === 'none' &&
    sendable.submitOn &&
    !!sendable.check?.ok &&
    !sendable.lookup?.productId &&
    i.role !== 'pack' &&
    i.trackingMode !== 'lot' &&
    i.status === 'draft' &&
    role !== 'viewer' &&
    !i.deletedAt &&
    !!i.boxBarcode &&
    !!p &&
    p.source !== 'community' &&
    !!install.catalogLookup &&
    !!install.catalogSubmit;
  const approveDraft = async (to: 'owned' | 'preordered' | 'wishlist') => {
    // One approval at a time: a second click would send the old version and fail (Antigravity).
    if (approving) return;
    setApproving(true);
    try {
      await api(inCollection(collectionId, `/items/${i.id}/status`), {
        method: 'POST',
        body: { to, version: i.version, ...(i.role === 'pack' ? { cascade: true } : {}) },
      });
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('detail.approveFailed') });
      setApproving(false);
      return;
    }
    if (canSendOnApprove && sendOnApprove !== null && sendOnApprove === approveSendKey) {
      try {
        await api(inCollection(collectionId, `/items/${i.id}/confirm-box-barcode`), { method: 'POST' });
        setSendNow(i.id);
      } catch (err) {
        // Approved; the barcode still waits on the item, so there's nothing to send yet.
        notifications.show({
          color: 'red',
          message: t('detail.barcodeNotConfirmed', {
            reason: err instanceof ApiError ? err.message : t('detail.approveFailed'),
          }),
        });
      }
    }
    try {
      await refresh();
    } finally {
      setApproving(false);
    }
  };
  const isSet = i.role === 'pack';
  const isRolling = !isSet && (i.category === 'locomotive' || i.category === 'rolling_stock');

  // With a lettered mark (leased car): "Dow Chemical · GATX 12345".
  const roadText = (nameId: string | null, number: string | null, mark: string | null) =>
    mark && road(nameId)
      ? `${road(nameId)} · ${[mark, number].filter(Boolean).join(' ')}`
      : [road(nameId), number].filter(Boolean).join(' ') || '—';

  // Back to the list this item was opened from (its tab, filters, page and sort), when that
  // list is this item's category or All items; otherwise to the tab the item lives in.
  const categoryPath = `/c/${collectionId}/${CATEGORY_SLUGS[i.category]}`;
  const allPath = `/c/${collectionId}/items`;
  const from = recalledList();
  const back =
    from && (from.path === categoryPath || from.path === allPath)
      ? {
          to: from.path + from.search,
          restore: true,
          label: from.path === allPath ? t('list.allItems') : CATEGORY_PLURALS[i.category],
        }
      : { to: categoryPath + viewSearchFor(i.status), restore: false, label: CATEGORY_PLURALS[i.category] };

  return (
    <Stack gap="md" pb="xl">
      <Anchor component={Link} to={back.to} state={back.restore ? RESTORE_STATE : undefined} size="sm">
        ← {back.label}
      </Anchor>
      <Group justify="space-between" align="flex-start">
        <div>
          <Group gap="xs">
            <Title order={2}>{title}</Title>
            <Badge variant="light" color={STATUS_COLORS[i.status]}>
              {STATUS_LABELS[i.status]}
            </Badge>
            {i.deletedAt && <Badge color="red">{t('detail.inTrash')}</Badge>}
          </Group>
          <Text c="dimmed" size="sm">
            {[
              isSet ? t('detail.set') : CATEGORY_LABELS[i.category],
              maker(p?.manufacturerId),
              p?.soldOnlyInSet ? t('detail.onlyInASet') : p?.catalogNumberRaw,
              scale(p?.scaleId),
            ]
              .filter(Boolean)
              .join(' · ')}
          </Text>
          {p?.source === 'community' && (
            <Text c="dimmed" size="xs">
              {p.communityCredit
                ? t('detail.fromCatalogCredit', { credit: p.communityCredit })
                : t('detail.fromCatalog')}
            </Text>
          )}
          {i.partOfItemId && (
            <Text size="sm">
              {t('detail.partOfSet')}{' '}
              <Anchor component={Link} to={`/c/${collectionId}/items/${i.partOfItemId}`}>
                {parentSet.data?.name ?? parentProduct.data?.name ?? t('detail.thisCameIn')}
              </Anchor>
            </Text>
          )}
          {(inSeries.data ?? []).map((s) => (
            <Text size="sm" key={s.seriesId}>
              <Anchor component={Link} to={`/c/${collectionId}/series/${s.seriesId}`}>
                {s.number
                  ? t('detail.inSeries', { number: s.number, series: s.seriesName })
                  : t('detail.inSeriesUnnumbered', { label: s.label, series: s.seriesName })}
              </Anchor>
            </Text>
          ))}
        </div>
        {!i.deletedAt && (
          <Group gap="xs">
            {i.status === 'draft' && role !== 'viewer' && (
              <Button.Group>
                <Button leftSection={<IconCheck size={16} />} loading={approving} onClick={() => approveDraft('owned')}>
                  {t('detail.approveOwned')}
                </Button>
                <Menu position="bottom-end">
                  <Menu.Target>
                    <Button
                      px={8}
                      aria-label={t('detail.approveOther')}
                      style={{ borderLeft: '1px solid rgba(255,255,255,0.35)' }}
                    >
                      <IconChevronDown size={16} />
                    </Button>
                  </Menu.Target>
                  <Menu.Dropdown>
                    <Menu.Item onClick={() => approveDraft('preordered')}>{t('detail.approvePreordered')}</Menu.Item>
                    <Menu.Item onClick={() => approveDraft('wishlist')}>{t('detail.approveWishlist')}</Menu.Item>
                  </Menu.Dropdown>
                </Menu>
              </Button.Group>
            )}
            {i.status === 'preordered' && role !== 'viewer' && (
              <Button
                variant="light"
                leftSection={<IconPackageImport size={16} />}
                onClick={() => setDialog('receive')}
              >
                {t('detail.markArrived')}
              </Button>
            )}
            <Button leftSection={<IconEdit size={16} />} component={Link} to="edit">
              {t('detail.edit')}
            </Button>
            {i.status === 'owned' && role !== 'viewer' && (
              <Button variant="default" leftSection={<IconCash size={16} />} onClick={() => setDialog('sell')}>
                {t('detail.sell')}
              </Button>
            )}
            <Menu position="bottom-end">
              <Menu.Target>
                <Button variant="default" rightSection={<IconChevronDown size={14} />}>
                  {t('detail.more')}
                </Button>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Item leftSection={<IconArrowsExchange size={14} />} onClick={() => setDialog('status')}>
                  {t('detail.changeStatus')}
                </Menu.Item>
                <Menu.Item leftSection={<IconPencilBolt size={14} />} onClick={() => setDialog('mod')}>
                  {t('detail.recordMod')}
                </Menu.Item>
                {role !== 'viewer' && mountActions(i, mounts.data).addLoad && (
                  <Menu.Item leftSection={<IconStack2 size={14} />} onClick={() => setMountPick('loads')}>
                    {t('mounts.addLoad')}
                  </Menu.Item>
                )}
                {role !== 'viewer' && mountActions(i, mounts.data).putOnCar && (
                  <Menu.Item leftSection={<IconStack2 size={14} />} onClick={() => setMountPick('cars')}>
                    {t('mounts.putOnCar')}
                  </Menu.Item>
                )}
                {!i.partOfItemId && (
                  <Menu.Item leftSection={<IconTransfer size={14} />} onClick={() => setDialog('transfer')}>
                    {t('detail.moveGive')}
                  </Menu.Item>
                )}
                <Menu.Divider />
                <Menu.Item color="red" leftSection={<IconTrash size={14} />} onClick={() => setDialog('delete')}>
                  {t('detail.trash')}
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>
          </Group>
        )}
      </Group>

      {canSendOnApprove && (
        <Alert color="brass" variant="light">
          <Checkbox
            label={t('form.contribute')}
            description={t('detail.contributeOnApprove', { code: i.boxBarcode })}
            checked={sendOnApprove !== null && sendOnApprove === approveSendKey}
            onChange={(e) => setSendOnApprove(e.currentTarget.checked ? approveSendKey : null)}
          />
        </Alert>
      )}

      {isRolling && (
        <SimpleGrid cols={{ base: 1, sm: 2 }}>
          <Card title={t('detail.asDelivered')}>
            <Fact
              label={t('detail.roadNumber')}
              value={roadText(i.deliveredRoadNameId, i.deliveredRoadNumber, i.deliveredReportingMark)}
            />
          </Card>
          <Card title={t('detail.asNow')}>
            <Fact
              label={t('detail.roadNumber')}
              value={roadText(i.currentRoadNameId, i.currentRoadNumber, i.currentReportingMark)}
            />
            <Fact label={t('detail.weathered')} value={i.isWeathered ? t('common:yes') : t('common:no')} />
          </Card>
        </SimpleGrid>
      )}

      {i.status === 'preordered' && eta.data?.suggestion && (
        <EtaSuggestionBar
          collectionId={collectionId}
          suggestion={eta.data.suggestion}
          current={dateText(i.etaOn, i.etaPrecision)}
          canEdit={role !== 'viewer' && !i.deletedAt}
        />
      )}

      {isSet && (
        <SetContents
          collectionId={collectionId}
          itemId={i.id}
          packStatus={i.status}
          canEdit={role !== 'viewer' && !i.deletedAt}
          roadName={road}
        />
      )}

      <ItemMounts
        collectionId={collectionId}
        item={i}
        canEdit={role !== 'viewer'}
        picking={mountPick}
        onPicking={setMountPick}
      />

      <SimpleGrid cols={{ base: 1, sm: 2 }}>
        <Card title={t('detail.yourCopy')}>
          <Fact label={t('detail.condition')} value={conditionLabel(i.conditionGrade, scaleSetting)} />
          <Fact
            label={t('detail.box')}
            value={
              [packaging(i.packagingTypeId), conditionLabel(i.boxConditionGrade, scaleSetting)]
                .filter(Boolean)
                .join(', ') || null
            }
          />
          <Fact label={t('detail.location')} value={location(i.locationId)} />
          {i.ownerMemberId && (
            <Fact label={t('detail.owner')} value={owners.data?.find((o) => o.id === i.ownerMemberId)?.name ?? null} />
          )}
          <Fact
            label={t('detail.acquired')}
            value={[
              dateText(i.acquiredOn, i.acquiredPrecision),
              LABELS.acquisitionType[i.acquisitionType as keyof typeof LABELS.acquisitionType],
            ]
              .filter(Boolean)
              .join(' · ')}
          />
          {i.status === 'preordered' && (
            <Fact
              label={
                eta.data?.timing === 'late'
                  ? t('detail.expectedLate')
                  : eta.data?.timing === 'due'
                    ? t('detail.expectedDue')
                    : t('detail.expected')
              }
              value={[
                // A piece of a set with no date of its own is expected with the set.
                (i.etaOn
                  ? dateText(i.etaOn, i.etaPrecision)
                  : dateText(parentSet.data?.etaOn ?? null, parentSet.data?.etaPrecision ?? null)) ??
                  t('detail.notKnown'),
                i.slipCount > 0 && t('detail.pushedBack', { count: i.slipCount }),
              ]
                .filter(Boolean)
                .join(' · ')}
            />
          )}
          {i.status === 'wishlist' && i.wishlistPriority != null && (
            <Fact
              label={t('detail.priority')}
              value={PRIORITY_LABELS[i.wishlistPriority] ?? t('detail.level', { level: i.wishlistPriority })}
            />
          )}
          {i.status === 'wishlist' && (
            <Fact
              label={t('detail.maxPrice')}
              value={
                i.wishlistMaxPriceMinor != null
                  ? formatMoney(i.wishlistMaxPriceMinor, i.wishlistCurrency ?? 'USD')
                  : null
              }
            />
          )}
          <Fact label={t('detail.serial')} value={i.serialNumber} />
          <Fact label={t('detail.tags')} value={i.tagIds.map((id) => tag(id)).join(', ') || null} />
          {i.forSale && (
            <Fact
              label={t('detail.forSale')}
              value={
                i.askingPriceMinor != null
                  ? formatMoney(i.askingPriceMinor, i.askingCurrency ?? 'USD')
                  : t('common:yes')
              }
            />
          )}
          {i.forSale && <Fact label={t('detail.saleNote')} value={i.saleNote} />}
          {/* Gone from the collection: what it was offered at stays for reference (2026-12-16). */}
          {!i.forSale && i.status !== 'owned' && i.askingPriceMinor != null && (
            <Fact label={t('detail.wasAsking')} value={formatMoney(i.askingPriceMinor, i.askingCurrency ?? 'USD')} />
          )}
          {!i.forSale && i.status !== 'owned' && i.saleNote && <Fact label={t('detail.saleNote')} value={i.saleNote} />}
        </Card>
        <Card title={t('detail.cost')}>
          {cost.data ? (
            <>
              <Text fz="xl" fw={600}>
                {cost.data.totalMinor == null
                  ? t('detail.unknown')
                  : formatMoney(cost.data.totalMinor, cost.data.currency)}
                {cost.data.estimated && (
                  <Badge ml="xs" variant="light" color="brass" size="sm">
                    {t('detail.estimate')}
                  </Badge>
                )}
              </Text>
              {cost.data.totalMinor == null && (
                <Text size="sm" c="dimmed">
                  {cost.data.unknownBecause.includes('missing_rate') ? t('detail.otherCurrency') : t('detail.noPrice')}
                </Text>
              )}
              {purchase.data && <PurchaseFacts purchase={purchase.data} />}
              {purchase.data &&
                !purchase.data.preorderedOn &&
                BOUGHT.includes(i.status) &&
                i.trackingMode !== 'lot' &&
                purchaseOrder.data &&
                purchaseOrder.data.status !== 'draft' &&
                role !== 'viewer' &&
                !i.deletedAt &&
                !i.partOfItemId && (
                  <div>
                    <Anchor component="button" type="button" size="sm" mt={4} onClick={() => setDialog('preorder')}>
                      {t('detail.addPreorder')}
                    </Anchor>
                  </div>
                )}
              {cost.data.parts
                .filter((part) => !(part.source === 'purchase' && purchase.data))
                .map((part, n) => (
                  <Fact
                    // biome-ignore lint/suspicious/noArrayIndexKey: parts have no id and never reorder
                    key={n}
                    label={
                      ['modification', 'purchase', 'gift', 'price_paid'].includes(part.source)
                        ? t(`detail.part.${part.source as 'modification' | 'purchase' | 'gift' | 'price_paid'}`)
                        : t('detail.part.estimate')
                    }
                    value={formatMoney(part.amountMinor, part.currency)}
                  />
                ))}
              {!purchase.data && purchase.isSuccess && role !== 'viewer' && !i.deletedAt && !i.partOfItemId && (
                <Anchor component={Link} to={`../../orders/new?item=${i.id}`} relative="path" size="sm" mt={4}>
                  {i.pricePaidMinor != null ? t('detail.addToOrder') : t('detail.putOnOrder')}
                </Anchor>
              )}
            </>
          ) : (
            <Loading size="sm" />
          )}
        </Card>
      </SimpleGrid>

      <SimpleGrid cols={{ base: 1, sm: 2 }}>
        <ValueCard
          collectionId={collectionId}
          itemId={i.id}
          baseCurrency={settings.data.collection.baseCurrency}
          canEdit={role !== 'viewer' && !i.deletedAt}
        />
        {sale.data && (
          <Card title={t('detail.sold')}>
            <Fact
              label={t('detail.sold')}
              value={
                <Anchor component={Link} to={`../../orders/${sale.data.orderId}`} relative="path" size="sm">
                  {[sale.data.buyerName, dateText(sale.data.orderedOn, 'day')].filter(Boolean).join(' · ')}
                </Anchor>
              }
            />
            <Fact label={t('detail.price')} value={formatMoney(sale.data.priceMinor, sale.data.currency)} />
            <Fact label={t('detail.cashInHand')} value={formatMoney(sale.data.proceedsMinor, sale.data.currency)} />
            <Fact
              label={t('detail.gainLoss')}
              value={
                sale.data.gainMinor == null ? (
                  <Text span c="dimmed" size="sm">
                    {t('detail.noCost')}
                  </Text>
                ) : (
                  <Text span size="sm" fw={600} c={sale.data.gainMinor < 0 ? 'red' : 'green'}>
                    {sale.data.gainMinor < 0 ? '−' : '+'}
                    {formatMoney(Math.abs(sale.data.gainMinor), sale.data.baseCurrency)}
                  </Text>
                )
              }
            />
          </Card>
        )}
      </SimpleGrid>

      {!isSet && i.trackingMode !== 'lot' && (
        <BoxBarcode
          collectionId={collectionId}
          itemId={i.id}
          version={i.version}
          boxBarcode={i.boxBarcode}
          hasProduct={!!i.productId}
          productBarcodes={p?.identifiers ?? []}
          canEdit={role !== 'viewer' && !i.deletedAt}
          onChanged={refresh}
        />
      )}

      {p && i.status !== 'draft' && (
        <CatalogCard
          collectionId={collectionId}
          item={i}
          product={p}
          canEdit={role !== 'viewer' && !i.deletedAt}
          roadName={road}
          offerSend={offerSend || sendNow === i.id}
          onOfferShown={() => {
            setSendNow(null);
            if (offerSend) navigate(routeLocation.pathname, { replace: true, state: null });
          }}
        />
      )}

      <Attachments
        collectionId={collectionId}
        target="item"
        targetId={i.id}
        canEdit={role !== 'viewer' && !i.deletedAt}
      />

      {(mods.data ?? []).length > 0 && (
        <ModificationPhotos
          collectionId={collectionId}
          mods={mods.data ?? []}
          canEdit={role !== 'viewer' && !i.deletedAt}
        />
      )}

      {[i.locomotive, i.equipment, i.structure, i.electronics].some(hasDetail) && (
        <Card title={t('detail.details')}>
          <SimpleGrid cols={{ base: 1, sm: 3 }} spacing={4}>
            {i.locomotive && (
              <>
                <Fact
                  label={t('detail.dcc')}
                  value={LABELS.dccStatus[i.locomotive.dccStatus as keyof typeof LABELS.dccStatus]}
                />
                <Fact label={t('detail.decoder')} value={decoder(i.locomotive.decoderModelId as string | null)} />
                <Fact
                  label={t('detail.address')}
                  value={
                    [i.locomotive.shortAddress, i.locomotive.longAddress].filter((x) => x != null).join(' / ') || null
                  }
                />
              </>
            )}
            {i.equipment && (
              <>
                {i.category === 'rolling_stock' && (
                  <Fact label={t('detail.carType')} value={carType(i.equipment.carTypeId as string | null)} />
                )}
                <Fact
                  label={t('detail.couplers')}
                  value={
                    [
                      coupler(i.equipment.couplerTypeId as string | null),
                      i.equipment.couplersConverted ? t('detail.converted') : null,
                    ]
                      .filter(Boolean)
                      .join(', ') || null
                  }
                />
                <Fact label={t('detail.wheels')} value={wheel(i.equipment.wheelTypeId as string | null)} />
                <Fact
                  label={t('detail.weight')}
                  value={showMeasure(i.equipment.weightG as number | null, units.weight)}
                />
                <Fact
                  label={t('detail.length')}
                  value={showMeasure(i.equipment.lengthScaleFt as number | null, units.scaleLength)}
                />
                <Fact label={t('detail.built')} value={i.equipment.builtLabel as string | null} />
              </>
            )}
            {i.structure && (
              <>
                <Fact
                  label={t('detail.buildState')}
                  value={LABELS.buildState[i.structure.buildState as keyof typeof LABELS.buildState]}
                />
                <Fact
                  label={t('detail.construction')}
                  value={LABELS.construction[i.structure.construction as keyof typeof LABELS.construction]}
                />
                <Fact label={t('detail.lighted')} value={i.structure.lighted ? t('common:yes') : null} />
              </>
            )}
            {i.electronics && (
              <>
                <Fact label={t('detail.firmware')} value={i.electronics.firmwareVersion as string | null} />
                <Fact label={t('detail.hardware')} value={i.electronics.hardwareRevision as string | null} />
              </>
            )}
          </SimpleGrid>
        </Card>
      )}

      {(i.notes || i.conditionNote) && (
        <Card title={t('detail.notes')}>
          {i.conditionNote && <Text size="sm">{t('detail.conditionNote', { note: i.conditionNote })}</Text>}
          {i.notes && (
            <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>
              {i.notes}
            </Text>
          )}
        </Card>
      )}

      <ServiceCard
        collectionId={collectionId}
        itemId={i.id}
        canEdit={role !== 'viewer' && !i.deletedAt}
        serviceable={i.role !== 'pack' && !i.deletedAt}
        owned={i.status === 'owned'}
        currency={settings.data?.collection.baseCurrency ?? 'USD'}
      />

      <Card title={t('detail.history')}>
        <History
          entries={history.data?.entries ?? []}
          mods={mods.data ?? []}
          roadName={road}
          undo={history.data?.undo ?? null}
          collectionId={collectionId}
          item={i}
          canEdit={role !== 'viewer' && !i.deletedAt}
          onDone={refresh}
        />
      </Card>

      <TransferModal
        opened={dialog === 'transfer'}
        collectionId={collectionId}
        items={[{ id: i.id, displayName: title }]}
        onClose={() => setDialog(null)}
      />
      <SellModal
        opened={dialog === 'sell'}
        collectionId={collectionId}
        currency={settings.data.collection.baseCurrency}
        items={[
          {
            id: i.id,
            displayName: title,
            askingPriceMinor: i.forSale ? i.askingPriceMinor : null,
            askingCurrency: i.askingCurrency,
          },
        ]}
        onClose={() => setDialog(null)}
      />
      {dialog === 'preorder' && purchase.data && (
        <PreorderHistoryModal
          collectionId={collectionId}
          itemId={i.id}
          purchase={purchase.data}
          onClose={() => setDialog(null)}
          onDone={refresh}
        />
      )}
      <ReceiveModal
        opened={dialog === 'receive'}
        collectionId={collectionId}
        items={[
          {
            id: i.id,
            displayName: title,
            purchase:
              purchase.data && purchaseOrder.data
                ? {
                    orderId: purchase.data.orderId,
                    retailerName: purchase.data.retailerName,
                    orderNumber: purchase.data.orderNumber,
                    currency: purchase.data.currency,
                    orderBalanceDueMinor: purchaseOrder.data.balanceDueMinor,
                    itemBalanceDueMinor: purchaseOrder.data.lines.find((l) => l.itemId === i.id)?.balanceDueMinor ?? 0,
                  }
                : null,
          },
        ]}
        onClose={() => setDialog(null)}
        onDone={() => setDialog(null)}
      />
      {dialog === 'status' && (
        <StatusDialog collectionId={collectionId} item={i} onClose={() => setDialog(null)} onDone={refresh} />
      )}
      {dialog === 'mod' && (
        <ModificationDialog
          collectionId={collectionId}
          item={i}
          currency={settings.data.collection.baseCurrency}
          onClose={() => setDialog(null)}
          onDone={refresh}
        />
      )}
      {dialog === 'delete' && (
        <TrashItemModal
          collectionId={collectionId}
          item={i}
          purchase={purchase.data}
          onClose={() => setDialog(null)}
          onDone={async () => {
            await refresh();
            navigate('..', { relative: 'path' });
          }}
        />
      )}
    </Stack>
  );
}

/** True when a detail record has anything filled in (rows exist from creation, mostly empty). */
function hasDetail(d: Record<string, unknown> | null): boolean {
  if (!d) return false;
  return Object.entries(d).some(
    ([k, v]) =>
      k !== 'itemId' &&
      v !== null &&
      v !== false &&
      !(Array.isArray(v) && v.length === 0) &&
      !(typeof v === 'object' && v !== null && !Array.isArray(v) && Object.keys(v).length === 0),
  );
}

/** Photos kept with each modification, newest first (decided 2026-11-29: a section of its own). */
function ModificationPhotos({
  collectionId,
  mods,
  canEdit,
}: {
  collectionId: string;
  mods: Modification[];
  canEdit: boolean;
}) {
  const { t } = useTranslation(['items']);
  const sorted = [...mods].sort((a, b) => b.createdAt - a.createdAt);
  return (
    <Paper withBorder p="md" radius="md">
      <Title order={5}>{t('detail.modPhotos')}</Title>
      <Text size="sm" c="dimmed" mb="sm">
        {t('detail.modPhotosHint')}
      </Text>
      <Stack gap="lg">
        {sorted.map((m) => (
          <Attachments
            key={m.id}
            collectionId={collectionId}
            target="modification"
            targetId={m.id}
            canEdit={canEdit}
            bare
            title={[modTitle(m), m.description].filter(Boolean).join(' · ')}
          />
        ))}
      </Stack>
    </Paper>
  );
}

/** "Repaint (2026-10)", or just the kind when there's no date. */
function modTitle(m: Modification): string {
  const kind = MOD_LABELS[m.kind as keyof typeof MOD_LABELS] ?? m.kind;
  if (!m.performedOn) return kind;
  return i18n.t('items:detail.modTitle', {
    kind,
    when: m.performedOn.slice(0, m.performedPrecision === 'year' ? 4 : m.performedPrecision === 'day' ? 10 : 7),
  });
}

function History({
  entries: changes,
  mods,
  roadName,
  undo,
  collectionId,
  item,
  canEdit,
  onDone,
}: {
  entries: HistoryEntry[];
  mods: Modification[];
  roadName: (id: string | null) => string | null;
  /** The latest status change, if Undo can reverse it (from GET /items/:id/history). */
  undo: { eventId: string; to: Status } | null;
  collectionId: string;
  item: ItemView;
  canEdit: boolean;
  onDone: () => Promise<unknown>;
}) {
  const [undoing, setUndoing] = useState(false);
  const [editing, setEditing] = useState<Modification | null>(null);
  const show = (field: string, v: unknown) => {
    if (v == null) return '—';
    if (field.endsWith('road_name_id')) return roadName(v as string) ?? '—';
    if (typeof v === 'boolean') return v ? i18n.t('items:detail.yes') : i18n.t('items:detail.no');
    return String(v);
  };
  const entries = [
    ...changes.map((e) => ({
      at: e.at,
      key: e.id,
      title: e.title,
      body: e.lines.join(' · '),
      who: e.who,
      mod: null as Modification | null,
    })),
    ...mods.map((m) => ({
      at: m.createdAt,
      key: m.id,
      title: modTitle(m),
      body: [
        m.description,
        ...m.changes.map((c) =>
          i18n.t('items:detail.fieldChange', {
            field: FIELD_LABELS[c.field] ?? c.field.replace(/_/g, ' '),
            before: show(c.field, c.before),
            after: show(c.field, c.after),
          }),
        ),
        m.costMinor != null ? formatMoney(m.costMinor, m.costCurrency ?? 'USD') : null,
      ]
        .filter(Boolean)
        .join(' · '),
      who: null as string | null,
      mod: m,
    })),
  ].sort((a, b) => b.at - a.at);
  if (entries.length === 0)
    return (
      <Text size="sm" c="dimmed">
        {i18n.t('items:detail.nothing')}
      </Text>
    );
  return (
    <>
      {undo && (
        <Button
          variant="default"
          size="xs"
          mb="md"
          loading={undoing}
          leftSection={<IconArrowBackUp size={14} />}
          onClick={async () => {
            setUndoing(true);
            try {
              await api(inCollection(collectionId, `/items/${item.id}/status/undo`), {
                method: 'POST',
                body: { version: item.version, eventId: undo.eventId },
              });
              await onDone();
            } catch (err) {
              notifications.show({
                color: 'red',
                message: err instanceof ApiError ? err.message : i18n.t('items:detail.failed'),
              });
            } finally {
              setUndoing(false);
            }
          }}
        >
          {i18n.t('items:detail.undoStatus', { status: STATUS_LABELS[undo.to] })}
        </Button>
      )}
      <Timeline bulletSize={12} lineWidth={2}>
        {entries.map((e) => (
          <Timeline.Item
            key={e.key}
            title={
              <Text size="sm" fw={500}>
                {e.title}
              </Text>
            }
          >
            {e.body && (
              <Text size="sm" c="dimmed">
                {e.body}
              </Text>
            )}
            <Text size="xs" c="dimmed">
              {new Date(e.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
              {e.who ? i18n.t('items:detail.by', { who: e.who }) : ''}
            </Text>
            {canEdit && e.mod && (
              <Button variant="subtle" size="compact-xs" onClick={() => setEditing(e.mod)}>
                {i18n.t('items:detail.mod.editDate')}
              </Button>
            )}
          </Timeline.Item>
        ))}
      </Timeline>
      {editing && (
        <ModificationDateDialog
          key={editing.id}
          collectionId={collectionId}
          mod={editing}
          onClose={() => setEditing(null)}
          onDone={onDone}
        />
      )}
    </>
  );
}

/** Edits when a recorded modification was done (the record's date; its changes stay as they were). */
function ModificationDateDialog({
  collectionId,
  mod,
  onClose,
  onDone,
}: {
  collectionId: string;
  mod: Modification;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const { t } = useTranslation(['items', 'common']);
  const guard = useInputGuard();
  const [performed, setPerformed] = useState<FuzzyDate | null>(
    mod.performedOn
      ? { on: mod.performedOn, precision: (mod.performedPrecision ?? 'day') as FuzzyDate['precision'] }
      : null,
  );
  const [busy, setBusy] = useState(false);
  return (
    <InputGuard value={guard}>
      <Modal opened onClose={onClose} title={t('detail.mod.editTitle')}>
        <Stack>
          <FuzzyDateInput label={t('detail.mod.when')} value={performed} onChange={setPerformed} />
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              {t('common:cancel')}
            </Button>
            <Button
              loading={busy}
              onClick={async () => {
                if (guard.blocked()) return;
                setBusy(true);
                try {
                  await api(inCollection(collectionId, `/modifications/${mod.id}`), {
                    method: 'PATCH',
                    body: { version: mod.version, performed },
                  });
                  await onDone();
                  onClose();
                } catch (err) {
                  notifications.show({
                    color: 'red',
                    message: err instanceof ApiError ? err.message : t('detail.failed'),
                  });
                } finally {
                  setBusy(false);
                }
              }}
            >
              {t('detail.mod.saveDate')}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </InputGuard>
  );
}

const GONE_STATUSES: readonly Status[] = ['sold', 'traded', 'given_away', 'lost', 'disposed'];

export function StatusDialog({
  collectionId,
  item,
  onClose,
  onDone,
}: {
  collectionId: string;
  item: ItemView;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const { t } = useTranslation(['items', 'common']);
  const choices = NEXT_STATUSES[item.status];
  const [to, setTo] = useState<Status | null>(choices[0] ?? null);
  const [effectiveOn, setEffectiveOn] = useState(todayLocal());
  const [reason, setReason] = useState('');
  const [cascade, setCascade] = useState(true);
  // Loads riding on it in its status go with it when it leaves the collection (§13 2026-12-11).
  const [withLoads, setWithLoads] = useState(true);
  const mounts = useItemMounts(collectionId, item.id);
  const leaving = !GONE_STATUSES.includes(item.status) && to !== null && GONE_STATUSES.includes(to);
  // A set carries nothing itself: with its items going too, ask which loads ride on its cars
  // (the same list the Sell dialog uses).
  const setLoads = useQuery({
    queryKey: [collectionId, 'loads-going-along', item.id],
    queryFn: () =>
      api<{ loads: { id: string }[] }>(inCollection(collectionId, '/items/loads-going-along'), {
        method: 'POST',
        body: { itemIds: [item.id] },
      }),
    enabled: item.role === 'pack' && item.status === 'owned',
    staleTime: 0,
  });
  const riding =
    item.role === 'pack'
      ? cascade
        ? (setLoads.data?.loads ?? [])
        : []
      : (mounts.data?.carrying ?? []).filter((m) => m.status === item.status);
  const [busy, setBusy] = useState(false);
  return (
    <Modal opened onClose={onClose} title={t('detail.status.title')}>
      <Stack>
        <Select
          label={t('detail.status.new')}
          data={choices.map((s) => ({ value: s, label: STATUS_LABELS[s] }))}
          value={to}
          onChange={(v) => setTo(v as Status)}
          allowDeselect={false}
        />
        <TextInput
          label={t('detail.status.when')}
          type="date"
          value={effectiveOn}
          onChange={(e) => setEffectiveOn(e.currentTarget.value)}
        />
        <TextInput
          label={t('detail.status.note')}
          placeholder={t('detail.status.notePlaceholder')}
          value={reason}
          onChange={(e) => setReason(e.currentTarget.value)}
        />
        {item.role === 'pack' && (
          <Checkbox
            label={t('detail.status.cascade')}
            checked={cascade}
            onChange={(e) => setCascade(e.currentTarget.checked)}
          />
        )}
        {leaving && riding.length > 0 && (
          <Checkbox
            label={t('detail.status.loads', { count: riding.length })}
            description={t('detail.status.loadsHint')}
            checked={withLoads}
            onChange={(e) => setWithLoads(e.currentTarget.checked)}
          />
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            {t('common:cancel')}
          </Button>
          <Button
            loading={busy}
            disabled={!to}
            onClick={async () => {
              setBusy(true);
              try {
                await api(inCollection(collectionId, `/items/${item.id}/status`), {
                  method: 'POST',
                  body: {
                    to,
                    version: item.version,
                    ...(effectiveOn ? { effectiveOn } : {}),
                    ...(reason.trim() ? { reason: reason.trim() } : {}),
                    ...(item.role === 'pack' ? { cascade } : {}),
                    ...(leaving && riding.length > 0 ? { loads: withLoads ? 'follow' : 'stay' } : {}),
                  },
                });
                await onDone();
                onClose();
              } catch (err) {
                notifications.show({
                  color: 'red',
                  message: err instanceof ApiError ? err.message : t('detail.failed'),
                });
              } finally {
                setBusy(false);
              }
            }}
          >
            {t('detail.status.button')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

function ModificationDialog({
  collectionId,
  item,
  currency,
  onClose,
  onDone,
}: {
  collectionId: string;
  item: ItemView;
  currency: string;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const { t } = useTranslation(['items', 'common']);
  const guard = useInputGuard();
  const [kind, setKind] = useState<string | null>(null);
  const [kindError, setKindError] = useState<string | null>(null);
  const [performed, setPerformed] = useState<FuzzyDate | null>(null);
  const [description, setDescription] = useState('');
  const [cost, setCost] = useState<Money | null>(null);
  const [roadNameId, setRoadNameId] = useState<string | null>(item.currentRoadNameId);
  const [roadNumber, setRoadNumber] = useState(item.currentRoadNumber ?? '');
  const [mark, setMark] = useState(item.currentReportingMark ?? '');
  const [weathered, setWeathered] = useState(item.isWeathered);
  const [busy, setBusy] = useState(false);
  const rolling = item.category === 'locomotive' || item.category === 'rolling_stock';
  return (
    <InputGuard value={guard}>
      <Modal opened onClose={onClose} title={t('detail.mod.title')} size="lg">
        <Stack>
          <Select
            label={t('detail.mod.what')}
            data={MODIFICATION_KINDS.map((k) => ({ value: k, label: MOD_LABELS[k] }))}
            placeholder={t('detail.mod.pick')}
            value={kind}
            error={kindError}
            onChange={(v) => {
              setKind(v);
              setKindError(null);
              if (v === 'weathering') setWeathered(true);
            }}
            allowDeselect={false}
          />
          <FuzzyDateInput label={t('detail.mod.when')} value={performed} onChange={setPerformed} />
          <Textarea
            label={t('detail.mod.description')}
            autosize
            minRows={2}
            value={description}
            onChange={(e) => setDescription(e.currentTarget.value)}
          />
          {rolling && (
            <SimpleGrid cols={{ base: 1, sm: 2 }}>
              <ReferenceSelect
                collectionId={collectionId}
                kind="road_name"
                label={t('detail.mod.roadNow')}
                value={roadNameId}
                onChange={setRoadNameId}
              />
              <TextInput
                label={t('detail.mod.numberNow')}
                value={roadNumber}
                onChange={(e) => setRoadNumber(e.currentTarget.value)}
              />
              <TextInput
                label={t('detail.mod.markNow')}
                description={t('detail.mod.markHint')}
                value={mark}
                maxLength={6}
                onChange={(e) => setMark(e.currentTarget.value.toUpperCase().replace(/[^A-Z&]/g, ''))}
              />
            </SimpleGrid>
          )}
          {rolling && (
            <Checkbox
              label={t('detail.mod.weathered')}
              checked={weathered}
              onChange={(e) => setWeathered(e.currentTarget.checked)}
            />
          )}
          <MoneyInput label={t('detail.mod.cost')} currency={currency} value={cost} onChange={setCost} maw={240} />
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              {t('common:cancel')}
            </Button>
            <Button
              loading={busy}
              onClick={async () => {
                if (guard.blocked()) return;
                if (!kind) {
                  setKindError(t('detail.mod.pickError'));
                  return;
                }
                const changes: Record<string, unknown> = {};
                if (rolling && roadNameId !== item.currentRoadNameId) changes.currentRoadNameId = roadNameId;
                if (rolling && (roadNumber.trim() || null) !== item.currentRoadNumber)
                  changes.currentRoadNumber = roadNumber.trim() || null;
                if (rolling && (mark || null) !== item.currentReportingMark)
                  changes.currentReportingMark = mark || null;
                if (rolling && weathered !== item.isWeathered) changes.isWeathered = weathered;
                setBusy(true);
                try {
                  await api(inCollection(collectionId, `/items/${item.id}/modifications`), {
                    method: 'POST',
                    body: {
                      kind,
                      ...(performed ? { performed } : {}),
                      ...(description.trim() ? { description: description.trim() } : {}),
                      ...(cost ? { cost } : {}),
                      changes,
                    },
                  });
                  await onDone();
                  onClose();
                } catch (err) {
                  notifications.show({
                    color: 'red',
                    message: err instanceof ApiError ? err.message : t('detail.failed'),
                  });
                } finally {
                  setBusy(false);
                }
              }}
            >
              {t('detail.mod.save')}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </InputGuard>
  );
}

/** Statuses of an item that was bought: only these can get their preorder added afterwards. */
const BOUGHT: Status[] = ['owned', 'sold', 'traded', 'given_away', 'lost', 'disposed'];

function PurchaseFacts({ purchase: pu }: { purchase: ItemPurchase }) {
  const { t } = useTranslation('items');
  const m = (minor: number) => formatMoney(minor, pu.currency);
  const when = new Date(`${pu.orderedOn}T00:00:00Z`).toLocaleDateString(undefined, {
    dateStyle: 'medium',
    timeZone: 'UTC',
  });
  return (
    <>
      <Fact
        label={t('detail.bought')}
        value={
          <Anchor component={Link} to={`../../orders/${pu.orderId}`} relative="path" size="sm">
            {[pu.retailerName, when, pu.orderNumber && t('detail.orderNumber', { number: pu.orderNumber })]
              .filter(Boolean)
              .join(' · ')}
          </Anchor>
        }
      />
      {pu.preorderedOn && (
        <Fact
          label={t('detail.preorderedOn')}
          value={
            <Anchor component={Link} to={`../../orders/${pu.preorderedOn.orderId}`} relative="path" size="sm">
              {pu.preorderedOn.orderNumber
                ? t('detail.orderNumber', { number: pu.preorderedOn.orderNumber })
                : t('detail.anotherOrder')}
            </Anchor>
          }
        />
      )}
      <Fact label={t('detail.price')} value={m(pu.lineTotalMinor)} />
      {pu.shippingMinor !== 0 && <Fact label={t('detail.shippingShare')} value={m(pu.shippingMinor)} />}
      {pu.taxMinor !== 0 && <Fact label={t('detail.taxShare')} value={m(pu.taxMinor)} />}
      {pu.feesMinor !== 0 && <Fact label={t('detail.feesShare')} value={m(pu.feesMinor)} />}
      {pu.discountMinor !== 0 && <Fact label={t('detail.discountShare')} value={`−${m(pu.discountMinor)}`} />}
      {pu.otherLines > 0 && (
        <Text size="xs" c="dimmed">
          {t('detail.sharedWith', { count: pu.otherLines })}
        </Text>
      )}
    </>
  );
}

interface EtaSuggestion {
  id: string;
  label: string;
  sourceUrl: string | null;
  note: string | null;
}

/** Claude found a different expected date (decided 2026-11-27): accept or dismiss it. */
function EtaSuggestionBar({
  collectionId,
  suggestion,
  current,
  canEdit,
}: {
  collectionId: string;
  suggestion: EtaSuggestion;
  current: string | null;
  canEdit: boolean;
}) {
  const { t } = useTranslation(['items', 'common']);
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const act = async (what: 'accept' | 'dismiss') => {
    setBusy(what);
    try {
      await api(inCollection(collectionId, `/items/eta-suggestions/${suggestion.id}/${what}`), { method: 'POST' });
      await queryClient.invalidateQueries({ queryKey: [collectionId] });
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('common:failed') });
    } finally {
      setBusy(null);
    }
  };
  return (
    <Alert color="grape" variant="light" title={t('detail.eta.title', { label: suggestion.label })}>
      <Text size="sm">
        {t('detail.eta.currently', { date: current ?? t('detail.eta.notKnown') })}
        {suggestion.note ? ` ${suggestion.note}.` : ''}{' '}
        {suggestion.sourceUrl && (
          <Anchor href={suggestion.sourceUrl} target="_blank" rel="noreferrer" size="sm">
            {t('detail.eta.where')}
          </Anchor>
        )}
      </Text>
      {canEdit && (
        <Group gap="xs" mt="xs">
          <Button size="xs" color="grape" loading={busy === 'accept'} onClick={() => act('accept')}>
            {t('detail.eta.accept', { label: suggestion.label })}
          </Button>
          <Button size="xs" variant="subtle" color="gray" loading={busy === 'dismiss'} onClick={() => act('dismiss')}>
            {t('detail.eta.dismiss')}
          </Button>
        </Group>
      )}
    </Alert>
  );
}
