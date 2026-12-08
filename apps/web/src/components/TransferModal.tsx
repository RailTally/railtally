// Move or give away items (decided 2026-11-28): to another collection on this RailTally, or
// as a file for another install. Asks each time whether the originals move (to this
// collection's trash) or are given away (they stay here as Given away); a file can also be
// just a copy. What comes along is four checkboxes, all on by default. Anything that would
// stop it (an item on an order here, a set item on its own…) shows before confirming.

import {
  Alert,
  Button,
  Checkbox,
  Group,
  Modal,
  Radio,
  SegmentedControl,
  Select,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { ApiError, api, inCollection, LONG_TIMEOUT_MS, timeoutSignal } from '../lib/api.ts';
import { useCollections } from '../lib/auth.ts';
import { uuidv7 } from '../lib/uuid.ts';

type Destination = 'collection' | 'file';
type Mode = 'move' | 'give_away' | 'copy';

const INCLUDE_KEYS = ['photos', 'details', 'history', 'paid'] as const;
type IncludeKey = (typeof INCLUDE_KEYS)[number];

export function TransferModal({
  opened,
  collectionId,
  items,
  onClose,
  onDone,
}: {
  opened: boolean;
  collectionId: string;
  items: { id: string; displayName: string | null }[];
  onClose: () => void;
  onDone?: () => void;
}) {
  const { t } = useTranslation(['items', 'common', 'errors']);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const collections = useCollections(true);
  const others = (collections.data ?? []).filter((c) => c.id !== collectionId && c.role !== 'viewer');
  const [destination, setDestination] = useState<Destination>('collection');
  const [targetId, setTargetId] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>('move');
  const [toName, setToName] = useState('');
  const [include, setInclude] = useState<Record<IncludeKey, boolean>>({
    photos: true,
    details: true,
    history: true,
    paid: true,
  });
  const [busy, setBusy] = useState(false);
  // A give-away download has no time limit; this lets the person stop waiting for a stalled one.
  const giveAwayWait = useRef<AbortController | null>(null);
  const [waitingOnGiveAway, setWaitingOnGiveAway] = useState(false);
  // A give-away sent without an answer (stopped, or the connection dropped) is sent again with
  // the same request id: the server then hands back the same file if it had finished, instead
  // of refusing items it already gave away. Only for exactly the same request.
  const pendingGiveAway = useRef<{ id: string; key: string } | null>(null);
  const [retryable, setRetryable] = useState(false);
  // Closing the dialog stops waiting too (it stays mounted while closed); the same give-away
  // can be sent again when it's reopened (Antigravity review of 336f435).
  const close = () => {
    giveAwayWait.current?.abort();
    onClose();
  };
  useEffect(() => () => giveAwayWait.current?.abort(), []);
  const itemIds = items.map((i) => i.id);
  const effectiveMode: Mode = destination === 'file' && mode === 'move' ? 'copy' : mode;
  const request = { itemIds, mode: effectiveMode, include, toName: toName.trim() || undefined };
  const requestKey = JSON.stringify(request);
  // The same give-away again, after no answer: allowed even though the items may now show as given.
  const sameAsUnanswered = retryable && pendingGiveAway.current?.key === requestKey;

  const check = useQuery({
    queryKey: [collectionId, 'transfer-check', itemIds.join(','), effectiveMode],
    queryFn: () =>
      api<{ problems: string[] }>(inCollection(collectionId, '/items/transfer-check'), {
        method: 'POST',
        body: { itemIds, mode: effectiveMode },
      }),
    enabled: opened && itemIds.length > 0,
  });
  const problems = check.data?.problems ?? [];
  const what =
    items.length === 1
      ? t('transfer.quoted', { name: items[0]?.displayName ?? t('transfer.thisItem') })
      : t('transfer.count', { count: items.length });

  const done = async (message: string) => {
    await queryClient.invalidateQueries({ queryKey: [collectionId] });
    notifications.show({ message });
    onDone?.();
    onClose();
  };

  const go = async () => {
    setBusy(true);
    try {
      if (destination === 'collection') {
        if (!targetId) return;
        const r = await api<{ itemIds: string[]; createdReferences: number }>(
          inCollection(collectionId, '/items/transfer'),
          {
            method: 'POST',
            body: { targetCollectionId: targetId, itemIds, mode, include },
            timeoutMs: LONG_TIMEOUT_MS,
          },
        );
        await queryClient.invalidateQueries({ queryKey: [targetId] });
        const target = others.find((c) => c.id === targetId)?.name ?? t('transfer.otherCollection');
        await done(
          t(mode === 'move' ? 'transfer.moved' : 'transfer.given', { count: r.itemIds.length, target }) +
            (r.createdReferences ? t('transfer.listsAdded', { count: r.createdReferences }) : ''),
        );
        if (mode === 'move') navigate(`/c/${collectionId}/items`);
        return;
      }
      // A file: the browser downloads the zip. A give-away is recorded before the file comes
      // back and can't be repeated, so cutting a slow download off would leave the items given
      // away with no file: a give-away has no time limit. A copy can simply be made again.
      const stop = effectiveMode === 'give_away' ? new AbortController() : null;
      if (stop && pendingGiveAway.current?.key !== requestKey) {
        pendingGiveAway.current = { id: uuidv7(), key: requestKey };
      }
      const requestId = stop ? pendingGiveAway.current?.id : undefined;
      giveAwayWait.current = stop;
      // Offered once it's slow, not on every give-away.
      const slow = stop ? setTimeout(() => setWaitingOnGiveAway(true), 20_000) : undefined;
      const signal = stop ? stop.signal : timeoutSignal(LONG_TIMEOUT_MS);
      let res: Response;
      let blob: Blob;
      let refused = false;
      try {
        res = await fetch(inCollection(collectionId, '/items/transfer-export'), {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...request, requestId }),
          signal,
        });
        if (!res.ok) {
          refused = true;
          const data = (await res.json().catch(() => ({}))) as { message?: string };
          throw new Error(data.message ?? t('transfer.fileFailed'));
        }
        blob = await res.blob();
      } catch (err) {
        if (stop && !refused) {
          // No answer: it may have gone through. Show what's true now, and offer the same request again.
          setRetryable(true);
          await queryClient.invalidateQueries({ queryKey: [collectionId] });
          throw new Error(t('transfer.stoppedWaiting', { what }));
        }
        if (!signal.aborted) throw err;
        throw new Error(t('errors:timeout'));
      } finally {
        clearTimeout(slow);
        giveAwayWait.current = null;
        setWaitingOnGiveAway(false);
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download =
        /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'railtally-items.zip';
      a.click();
      URL.revokeObjectURL(url);
      if (requestId) {
        // The browser has the file: the server's kept copy can go (it would anyway, in a day).
        pendingGiveAway.current = null;
        setRetryable(false);
        api(inCollection(collectionId, `/items/transfer-export/${requestId}`), { method: 'DELETE' }).catch(() => {});
      }
      await done(effectiveMode === 'give_away' ? t('transfer.savedGiven', { what }) : t('transfer.saved'));
    } catch (err) {
      notifications.show({
        color: 'red',
        message: err instanceof ApiError || err instanceof Error ? err.message : t('common:failed'),
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal opened={opened} onClose={close} title={t('transfer.title', { what })} size="lg">
      <Stack>
        <SegmentedControl
          value={destination}
          onChange={(v) => {
            setDestination(v as Destination);
            if (v === 'file' && mode === 'move') setMode('give_away');
          }}
          data={[
            { value: 'collection', label: t('transfer.toCollection') },
            { value: 'file', label: t('transfer.toFile') },
          ]}
        />
        {destination === 'collection' &&
          (others.length ? (
            <Select
              label={t('transfer.collection')}
              placeholder={t('transfer.pickCollection')}
              data={others.map((c) => ({ value: c.id, label: c.name }))}
              value={targetId}
              onChange={setTargetId}
            />
          ) : (
            <Text size="sm" c="dimmed">
              {t('transfer.noOthers')}
            </Text>
          ))}
        <Radio.Group label={t('transfer.originals')} value={mode} onChange={(v) => setMode(v as Mode)}>
          <Stack gap={6} mt={4}>
            {destination === 'collection' && <Radio value="move" label={t('transfer.move')} />}
            <Radio value="give_away" label={t('transfer.giveAway')} />
            {destination === 'file' && <Radio value="copy" label={t('transfer.copy')} />}
          </Stack>
        </Radio.Group>
        {destination === 'file' && mode === 'give_away' && (
          <TextInput
            label={t('transfer.givenTo')}
            placeholder={t('transfer.givenToPlaceholder')}
            value={toName}
            onChange={(e) => setToName(e.currentTarget.value)}
          />
        )}
        <Stack gap={6}>
          <Text size="sm" fw={500}>
            {t('transfer.comesAlong')}
          </Text>
          {INCLUDE_KEYS.map((k) => (
            <Checkbox
              key={k}
              label={t(`transfer.include.${k}`)}
              checked={include[k]}
              onChange={(e) => {
                const checked = e.currentTarget.checked;
                setInclude((s) => ({ ...s, [k]: checked }));
              }}
            />
          ))}
          <Text size="xs" c="dimmed">
            {t('transfer.staysNote')}
          </Text>
        </Stack>
        {problems.length > 0 && !sameAsUnanswered && (
          <Alert color="red" variant="light" title={t('transfer.cantYet')}>
            {problems.map((p) => (
              <Text size="sm" key={p}>
                {p}
              </Text>
            ))}
          </Alert>
        )}
        {waitingOnGiveAway && (
          <Alert variant="light" color="yellow">
            <Group justify="space-between" wrap="nowrap">
              <Text size="sm">{t('transfer.stillWaiting')}</Text>
              <Button variant="default" size="xs" onClick={() => giveAwayWait.current?.abort()}>
                {t('transfer.stopWaiting')}
              </Button>
            </Group>
          </Alert>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={close}>
            {t('common:cancel')}
          </Button>
          <Button
            loading={busy}
            disabled={
              (problems.length > 0 && !sameAsUnanswered) ||
              check.isPending ||
              (destination === 'collection' && !targetId)
            }
            onClick={go}
          >
            {destination === 'file'
              ? t('transfer.saveFile')
              : mode === 'move'
                ? t('transfer.moveButton')
                : t('transfer.giveButton')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
