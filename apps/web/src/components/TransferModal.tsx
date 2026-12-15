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
/** What a file request sends (besides its request id). */
interface FileRequest {
  itemIds: string[];
  /** Loads riding on the items go too; `loadIds` are the ones the dialog showed. */
  withLoads: boolean;
  loadIds: string[];
  mode: Mode;
  include: Record<IncludeKey, boolean>;
  toName: string | undefined;
}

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
  // Loads riding on these cars go along unless unticked (§13 2026-12-11).
  const [withLoads, setWithLoads] = useState(true);
  const [busy, setBusy] = useState(false);
  // A give-away download has no time limit; this lets the person stop waiting for a stalled one.
  const giveAwayWait = useRef<AbortController | null>(null);
  const [waitingOnGiveAway, setWaitingOnGiveAway] = useState(false);
  // A give-away that got no answer (stopped, or the connection dropped), kept exactly as sent:
  // Try again sends it with the same request id, and the server hands back the same file if it
  // had finished, instead of refusing items it already gave away. A snapshot, because the
  // dialog's own items can change meanwhile (the list refreshes: Codex review of 3dfac8b).
  const [unanswered, setUnanswered] = useState<{ id: string; body: FileRequest; what: string } | null>(null);
  // Closing the dialog stops waiting too (it stays mounted while closed); the same give-away
  // can be sent again when it's reopened (Antigravity review of 336f435).
  const close = () => {
    giveAwayWait.current?.abort();
    onClose();
  };
  useEffect(() => () => giveAwayWait.current?.abort(), []);
  const itemIds = items.map((i) => i.id);
  const effectiveMode: Mode = destination === 'file' && mode === 'move' ? 'copy' : mode;

  const check = useQuery({
    queryKey: [collectionId, 'transfer-check', itemIds.join(','), effectiveMode, withLoads],
    queryFn: () =>
      api<{ problems: string[]; loads: { id: string; displayName: string | null; roadNumber: string | null }[] }>(
        inCollection(collectionId, '/items/transfer-check'),
        { method: 'POST', body: { itemIds, mode: effectiveMode, withLoads } },
      ),
    enabled: opened && itemIds.length > 0,
    // Always asked afresh when the dialog opens: after "close it and try again" the old answer
    // (which loads ride along, what stops it) is exactly what changed.
    staleTime: 0,
  });
  const problems = check.data?.problems ?? [];
  const loads = check.data?.loads ?? [];
  // The server adds the loads riding on them when they go along, and refuses if they're no
  // longer the ones shown here (§13 2026-12-11).
  const loadChoice = { withLoads, loadIds: loads.map((l) => l.id) };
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

  /**
   * Downloads the items file. A give-away is recorded before the file comes back and can't be
   * made again under a new id, so it has no time limit (Stop waiting instead); a copy has one.
   */
  const saveFile = async (body: FileRequest, requestId: string | undefined, what: string) => {
    const stop = requestId ? new AbortController() : null;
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
        body: JSON.stringify({ ...body, requestId }),
        signal,
      });
      if (!res.ok) {
        refused = true;
        const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
        // Kept as an ApiError so a 409 (something changed since the check) can refresh the check.
        throw new ApiError(res.status, data.error ?? 'failed', data.message ?? t('transfer.fileFailed'), {});
      }
      blob = await res.blob();
    } catch (err) {
      if (requestId && !refused) {
        // No answer: it may have gone through. Show what's true now, and offer it again.
        setUnanswered({ id: requestId, body, what });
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
    a.download = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'railtally-items.zip';
    a.click();
    URL.revokeObjectURL(url);
    if (requestId) {
      // The browser has the file: the server's kept copy can go (it would anyway, in a day).
      setUnanswered(null);
      api(inCollection(collectionId, `/items/transfer-export/${requestId}`), { method: 'DELETE' }).catch(() => {});
    }
    await done(body.mode === 'give_away' ? t('transfer.savedGiven', { what }) : t('transfer.saved'));
  };

  /**
   * Something changed since the check (a load was moved, an item sold elsewhere): show what's
   * true now, and drop a kept give-away whose load list is no longer right.
   */
  const changedSinceCheck = (err: unknown) => {
    if (!(err instanceof ApiError) || err.status !== 409) return;
    setUnanswered(null);
    void check.refetch();
  };

  const tryAgain = async () => {
    if (!unanswered) return;
    setBusy(true);
    try {
      await saveFile(unanswered.body, unanswered.id, unanswered.what);
    } catch (err) {
      changedSinceCheck(err);
      notifications.show({ color: 'red', message: err instanceof Error ? err.message : t('common:failed') });
    } finally {
      setBusy(false);
    }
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
            body: { targetCollectionId: targetId, itemIds, mode, include, ...loadChoice },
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
      const body: FileRequest = {
        itemIds,
        mode: effectiveMode,
        include,
        toName: toName.trim() || undefined,
        ...loadChoice,
      };
      // A new give-away gets a new request id; an earlier unanswered one is no longer offered.
      setUnanswered(null);
      await saveFile(body, effectiveMode === 'give_away' ? uuidv7() : undefined, what);
    } catch (err) {
      changedSinceCheck(err);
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
          aria-label={t('transfer.destinationLabel')}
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
        {loads.length > 0 && (
          <Checkbox
            label={t('transfer.withLoads', { count: loads.length })}
            description={loads
              .map((l) => [l.displayName ?? t('transfer.thisItem'), l.roadNumber].filter(Boolean).join(' '))
              .join(', ')}
            checked={withLoads}
            onChange={(e) => setWithLoads(e.currentTarget.checked)}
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
        {unanswered && !waitingOnGiveAway && (
          <Alert variant="light" color="yellow">
            <Group justify="space-between" wrap="nowrap">
              <Text size="sm">{t('transfer.stoppedWaiting', { what: unanswered.what })}</Text>
              <Button variant="default" size="xs" loading={busy} onClick={tryAgain}>
                {t('transfer.tryAgain')}
              </Button>
            </Group>
          </Alert>
        )}
        {problems.length > 0 && (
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
            disabled={problems.length > 0 || check.isPending || (destination === 'collection' && !targetId)}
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
