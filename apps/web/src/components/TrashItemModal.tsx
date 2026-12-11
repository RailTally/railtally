// Move to trash, from an item's page. An item on a purchase order can leave the order alone,
// take the whole order to the trash too (2026-12-05), or, when the order lists other things,
// come off the order so the order and its other lines stay (2026-12-11).

import { Alert, Button, Checkbox, Group, Modal, Radio, Stack, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, api, inCollection } from '../lib/api.ts';
import type { ItemPurchase } from '../lib/items.ts';
import { formatMoney } from '../lib/money.ts';

/** What taking the item's line off its order would do (core previewItemLineRemoval). */
export interface OrderLineRemoval {
  orderId: string;
  orderVersion: number;
  lineId: string;
  currency: string;
  lineTotalMinor: number;
  totalBeforeMinor: number;
  totalAfterMinor: number;
  totalFollows: boolean;
  linesLeft: number;
  overpaidMinor: number;
}

type Choice = 'keep' | 'line' | 'order';

export function TrashItemModal({
  collectionId,
  item,
  purchase,
  onClose,
  onDone,
}: {
  collectionId: string;
  item: { id: string; role: string };
  purchase: ItemPurchase | null | undefined;
  onClose: () => void;
  /** After the item went to the trash. */
  onDone: () => Promise<void> | void;
}) {
  const { t } = useTranslation(['items', 'common']);
  const others = purchase ? purchase.otherLines > 0 : false;
  // The only line on its order: trashing the order with it is ticked (2026-12-05).
  const [choice, setChoice] = useState<Choice>(purchase && !others ? 'order' : 'keep');
  const [busy, setBusy] = useState(false);
  const queryClient = useQueryClient();
  const removal = useQuery({
    queryKey: [collectionId, 'item', item.id, 'order-line-removal'],
    queryFn: async () =>
      (
        await api<{ removal: OrderLineRemoval | null }>(
          inCollection(collectionId, `/items/${item.id}/order-line-removal`),
        )
      ).removal,
    enabled: others,
    // Always fresh when the dialog opens (the app's default keeps data 15 s; Antigravity review).
    staleTime: 0,
  });
  const orderName = purchase
    ? [purchase.retailerName, purchase.orderNumber && `#${purchase.orderNumber}`].filter(Boolean).join(' ') ||
      t('detail.trashOrderUnnamed')
    : '';
  // Only a preview of the order the dialog names counts: if the item moved to another order since,
  // the line choice is off until the dialog shows that order (Codex review 2026-12-11).
  const r = removal.data && removal.data.orderId === purchase?.orderId ? removal.data : null;
  const previewOrderId = removal.data?.orderId;
  const purchaseOrderId = purchase?.orderId;
  // The preview is fresher than the page's purchase: when it names another order, or comes back
  // empty (the item may have left its order, or its order's other lines gone), fetch the purchase
  // again too, once per preview, so the dialog shows the order as it is now.
  const stalePurchase =
    others && removal.isSuccess && (previewOrderId === undefined || previewOrderId !== purchaseOrderId);
  const previewAt = removal.dataUpdatedAt;
  useEffect(() => {
    if (stalePurchase && previewAt > 0) {
      void queryClient.invalidateQueries({ queryKey: [collectionId, 'item', item.id, 'purchase'] });
    }
  }, [stalePurchase, previewAt, queryClient, collectionId, item.id]);
  // What was picked is about the order shown when it was picked (the default, about the order the
  // dialog opened with). If the item moved to another order, or the order's other lines went,
  // since then, the dialog closes and says so, never quietly doing something else (Codex review
  // 2026-12-11).
  const pickedOn = useRef({ orderId: purchaseOrderId, others });
  const pick = (c: Choice) => {
    pickedOn.current = { orderId: purchaseOrderId, others };
    setChoice(c);
  };
  useEffect(() => {
    // While confirming, and after it worked (the page refreshes the purchase before leaving), the
    // order changing is this dialog's own doing.
    if (busy || choice === 'keep') return;
    // Trashing the whole order was picked (or ticked by default) for an order that listed only
    // this item, or one that listed others: either changing means asking again.
    if (
      purchaseOrderId !== pickedOn.current.orderId ||
      (choice === 'line' && !others) ||
      (choice === 'order' && others !== pickedOn.current.others)
    ) {
      notifications.show({ color: 'yellow', message: t('detail.trashOrderChanged') });
      onClose();
    }
  }, [busy, choice, purchaseOrderId, others, onClose, t]);

  const trash = async () => {
    // Never falls back to a plain delete: the button is off while there's no preview
    // (Codex adversarial review 2026-12-11).
    if (choice === 'line' && !r) return;
    setBusy(true);
    try {
      if (choice === 'line') {
        if (!r) return; // unreachable: checked above
        // The preview shown goes back, so the server refuses if anything in it changed.
        await api(inCollection(collectionId, `/items/${item.id}/trash-off-order`), {
          method: 'POST',
          body: {
            orderId: r.orderId,
            lineId: r.lineId,
            orderVersion: r.orderVersion,
            totalAfterMinor: r.totalAfterMinor,
            overpaidMinor: r.overpaidMinor,
          },
        });
        notifications.show({ message: t('detail.movedToTrashOffOrder') });
      } else {
        await api(inCollection(collectionId, `/items/${item.id}`), { method: 'DELETE' });
        const orderId = choice === 'order' ? purchase?.orderId : undefined;
        if (orderId) {
          try {
            await api(inCollection(collectionId, `/orders/${orderId}`), { method: 'DELETE' });
          } catch {
            notifications.show({ color: 'red', message: t('detail.trashOrderFailed') });
          }
        }
        notifications.show({ message: orderId ? t('detail.movedToTrashWithOrder') : t('detail.movedToTrash') });
      }
      await onDone();
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('detail.failed') });
      // A stale preview: the item's order (the page's purchase query) and the preview are both
      // under this key, so both come again (and the dialog closes if the order went).
      if (choice === 'line') void queryClient.invalidateQueries({ queryKey: [collectionId, 'item', item.id] });
      setBusy(false);
    }
  };

  return (
    <Modal opened onClose={onClose} title={t('detail.trashTitle')}>
      <Stack>
        <Text size="sm">
          {item.role === 'pack' ? t('detail.trashSet') : ''}
          {t('detail.trashRestore')}
        </Text>
        {purchase && !others && (
          <>
            <Checkbox
              label={t('detail.trashOrder', { order: orderName })}
              checked={choice === 'order'}
              onChange={(e) => pick(e.currentTarget.checked ? 'order' : 'keep')}
            />
            {choice === 'keep' && (
              <Text size="xs" c="dimmed">
                {t('detail.trashKeepOrder')}
              </Text>
            )}
          </>
        )}
        {purchase && others && (
          <Radio.Group
            label={t('detail.trashOrderChoice', { order: orderName })}
            value={choice}
            onChange={(v) => pick(v as Choice)}
          >
            <Stack gap="sm" mt="xs">
              <Radio value="keep" label={t('detail.trashChoiceKeep')} description={t('detail.trashKeepOrder')} />
              <Radio
                value="line"
                disabled={!r}
                label={t('detail.trashChoiceLine')}
                description={
                  r
                    ? r.totalFollows
                      ? t('detail.trashLineTotal', {
                          before: formatMoney(r.totalBeforeMinor, r.currency),
                          after: formatMoney(r.totalAfterMinor, r.currency),
                          count: r.linesLeft,
                        })
                      : t('detail.trashLineTotalKept', {
                          total: formatMoney(r.totalAfterMinor, r.currency),
                          count: r.linesLeft,
                        })
                    : removal.isSuccess
                      ? t('detail.trashLineUnavailable')
                      : undefined
                }
              />
              <Radio
                value="order"
                label={t('detail.trashChoiceOrder')}
                description={t('detail.trashOrderOthers', { count: purchase.otherLines })}
              />
            </Stack>
          </Radio.Group>
        )}
        {choice === 'line' && r && r.overpaidMinor > 0 && (
          <Alert color="yellow">
            {t('detail.trashLineOverpaid', { amount: formatMoney(r.overpaidMinor, r.currency) })}
          </Alert>
        )}
        {choice === 'line' && (
          <Text size="xs" c="dimmed">
            {t('detail.trashLineRestore')}
          </Text>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            {t('common:cancel')}
          </Button>
          <Button color="red" loading={busy} disabled={choice === 'line' && !r} onClick={trash}>
            {t('detail.trash')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
