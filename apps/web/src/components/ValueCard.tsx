// The item page's Value card (roadmap 2.6, decided 2026-11-25): the latest value of each
// kind with its date and source, "Add value", and the older values as history.

import { Anchor, Button, Collapse, Group, Modal, Select, Stack, Text, Textarea, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconPlus, IconX } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { labelMap } from '../i18n/index.ts';
import { ApiError, api, inCollection } from '../lib/api.ts';
import { todayLocal } from '../lib/dates.ts';
import { fuzzyDateLabel } from '../lib/items.ts';
import { formatMoney } from '../lib/money.ts';
import { ConfirmModal } from './ConfirmModal.tsx';
import { Card } from './Facts.tsx';
import { DayInput, InputGuard, type Money, MoneyInput, useInputGuard } from './inputs.tsx';

export type ValuationKind = 'replacement' | 'actual_cash' | 'market' | 'appraisal';
export type ValuationSource = 'manual' | 'msrp' | 'retailer_price' | 'sold_listing' | 'appraisal';

export interface Valuation {
  id: string;
  version: number;
  kind: ValuationKind;
  amountMinor: number;
  currency: string;
  asOfOn: string;
  source: ValuationSource;
  sourceUrl: string | null;
  note: string | null;
}

const KINDS = ['replacement', 'actual_cash', 'market', 'appraisal'] as const satisfies readonly ValuationKind[];
export const VALUATION_KIND_LABELS: Record<ValuationKind, string> = labelMap('labels:valuationKind', KINDS);
const KIND_HELP: Record<ValuationKind, string> = labelMap('items:value.help', KINDS);
export const SOURCE_LABELS: Record<ValuationSource, string> = labelMap('labels:valuationSource', [
  'manual',
  'msrp',
  'retailer_price',
  'sold_listing',
  'appraisal',
] as const satisfies readonly ValuationSource[]);

export function ValueCard({
  collectionId,
  itemId,
  baseCurrency,
  canEdit,
}: {
  collectionId: string;
  itemId: string;
  baseCurrency: string;
  canEdit: boolean;
}) {
  const { t } = useTranslation(['items', 'common']);
  const queryClient = useQueryClient();
  const key = [collectionId, 'item', itemId, 'valuations'];
  const list = useQuery({
    queryKey: key,
    queryFn: async () =>
      (await api<{ valuations: Valuation[] }>(inCollection(collectionId, `/items/${itemId}/valuations`))).valuations,
  });
  const [adding, setAdding] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [removing, setRemoving] = useState<Valuation | null>(null);
  const rows = list.data ?? [];
  // Newest first from the server, so the first of each kind is the current one.
  const current = KINDS.map((k) => rows.find((r) => r.kind === k)).filter((r): r is Valuation => !!r);
  const older = rows.filter((r) => !current.includes(r));

  const remove = async (v: Valuation) => {
    try {
      await api(inCollection(collectionId, `/valuations/${v.id}`), { method: 'DELETE' });
      await queryClient.invalidateQueries({ queryKey: key });
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('value.removeFailed') });
    }
  };

  const row = (v: Valuation, dim: boolean) => (
    <Group key={v.id} gap="xs" wrap="nowrap" justify="space-between" align="flex-start">
      <Text size="sm" c={dim ? 'dimmed' : undefined} style={{ minWidth: 0 }}>
        <Text span fw={dim ? 400 : 500} size="sm" w={90} display="inline-block">
          {VALUATION_KIND_LABELS[v.kind]}
        </Text>{' '}
        <b>{formatMoney(v.amountMinor, v.currency)}</b>{' '}
        <Text span c="dimmed" size="xs">
          {fuzzyDateLabel(v.asOfOn, 'day')} · {SOURCE_LABELS[v.source]}
          {v.sourceUrl && (
            <>
              {' · '}
              <Anchor href={v.sourceUrl} target="_blank" rel="noopener noreferrer" size="xs">
                {t('value.link')}
              </Anchor>
            </>
          )}
          {v.note && ` · ${v.note}`}
        </Text>
      </Text>
      {canEdit && (
        <Button
          size="compact-xs"
          variant="subtle"
          color="gray"
          aria-label={t('value.remove')}
          onClick={() => setRemoving(v)}
        >
          <IconX size={14} />
        </Button>
      )}
    </Group>
  );

  return (
    <Card
      title={t('value.title')}
      action={
        canEdit && (
          <Button size="xs" variant="light" leftSection={<IconPlus size={14} />} onClick={() => setAdding(true)}>
            {t('value.add')}
          </Button>
        )
      }
    >
      <ConfirmModal
        opened={!!removing}
        title={t('value.removeTitle')}
        body={t('value.removeBody', { kind: removing ? VALUATION_KIND_LABELS[removing.kind] : '' })}
        confirmLabel={t('common:delete')}
        onConfirm={() => removing && remove(removing)}
        onClose={() => setRemoving(null)}
      />
      {current.length === 0 ? (
        <Text size="sm" c="dimmed">
          {t('value.none')}
        </Text>
      ) : (
        current.map((v) => row(v, false))
      )}
      {older.length > 0 && (
        <>
          <Anchor component="button" type="button" size="xs" mt={4} onClick={() => setShowHistory((x) => !x)}>
            {showHistory
              ? t('value.hideOlder', { count: older.length })
              : t('value.showOlder', { count: older.length })}
          </Anchor>
          <Collapse expanded={showHistory}>
            <Stack gap={2}>{older.map((v) => row(v, true))}</Stack>
          </Collapse>
        </>
      )}
      <AddValueModal
        opened={adding}
        collectionId={collectionId}
        itemId={itemId}
        baseCurrency={baseCurrency}
        onClose={() => setAdding(false)}
        onSaved={async () => {
          setAdding(false);
          await queryClient.invalidateQueries({ queryKey: key });
        }}
      />
    </Card>
  );
}

function AddValueModal({
  opened,
  collectionId,
  itemId,
  baseCurrency,
  onClose,
  onSaved,
}: {
  opened: boolean;
  collectionId: string;
  itemId: string;
  baseCurrency: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation(['items', 'common']);
  const guard = useInputGuard();
  const today = todayLocal();
  const [kind, setKind] = useState<ValuationKind>('replacement');
  const [amount, setAmount] = useState<Money | null>(null);
  const [asOfOn, setAsOfOn] = useState(today);
  const [source, setSource] = useState<ValuationSource>('retailer_price');
  const [url, setUrl] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    setAmount(null);
    setAsOfOn(today);
    setUrl('');
    setNote('');
    setError(null);
  };

  const save = async () => {
    if (guard.blocked()) return;
    if (!amount) {
      setError(t('value.needAmount'));
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(asOfOn)) {
      setError(t('value.dateFormat'));
      return;
    }
    if (url.trim() && !/^https?:\/\//i.test(url.trim())) {
      setError(t('value.linkFormat'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api(inCollection(collectionId, `/items/${itemId}/valuations`), {
        method: 'POST',
        body: {
          kind,
          amountMinor: amount.amountMinor,
          currency: baseCurrency,
          asOfOn,
          source,
          sourceUrl: url.trim() || null,
          note: note.trim() || null,
        },
      });
      reset();
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('value.saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <InputGuard value={guard}>
      <Modal
        opened={opened}
        onClose={() => {
          reset();
          onClose();
        }}
        title={t('value.addTitle')}
      >
        <Stack>
          <Select
            label={t('value.kind')}
            description={KIND_HELP[kind]}
            data={KINDS.map((k) => ({ value: k, label: VALUATION_KIND_LABELS[k] }))}
            value={kind}
            allowDeselect={false}
            onChange={(v) => setKind((v ?? 'replacement') as ValuationKind)}
          />
          <Group grow align="flex-start">
            <MoneyInput label={t('value.amount')} currency={baseCurrency} value={amount} onChange={setAmount} />
            <DayInput label={t('value.asOf')} value={asOfOn} onChange={setAsOfOn} />
          </Group>
          <Select
            label={t('value.source')}
            data={(Object.keys(SOURCE_LABELS) as ValuationSource[]).map((s) => ({ value: s, label: SOURCE_LABELS[s] }))}
            value={source}
            allowDeselect={false}
            onChange={(v) => setSource((v ?? 'manual') as ValuationSource)}
          />
          <TextInput
            label={t('value.linkLabel')}
            placeholder={t('value.linkPlaceholder')}
            value={url}
            onChange={(e) => setUrl(e.currentTarget.value)}
          />
          <Textarea
            label={t('value.note')}
            autosize
            minRows={1}
            value={note}
            onChange={(e) => setNote(e.currentTarget.value)}
          />
          {error && (
            <Text c="red" size="sm">
              {error}
            </Text>
          )}
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              {t('common:cancel')}
            </Button>
            <Button loading={busy} onClick={save}>
              {t('value.add')}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </InputGuard>
  );
}
