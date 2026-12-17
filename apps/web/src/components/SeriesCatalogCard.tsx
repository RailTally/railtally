// The community catalog card on a Series page (docs/community-catalog.md §6.7, SR6b): send a
// series checklist the catalog doesn't have, see the review's answer, and choose Apply / Keep
// mine for names and numbers the catalog has differently. The rules live in core; the card only
// shows what the server says and asks it to act.

import {
  Alert,
  Anchor,
  Badge,
  Button,
  Checkbox,
  Group,
  List,
  Modal,
  Stack,
  Text,
  Textarea,
  TextInput,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, api, type CoreMessage, coreMessageText, inCollection } from '../lib/api.ts';
import { useRefreshInstallSettings } from '../lib/queries.ts';
import { Card } from './Facts.tsx';
import { FindSeriesModal } from './FindSeriesModal.tsx';

interface SendPlace {
  number: string | null;
  label: string;
  kind: 'regular' | 'special';
  note: string | null;
  position: number;
  productIds: string[];
}

export interface SeriesCatalogView {
  state: 'none' | 'dismissed' | 'submitted' | 'approved' | 'rejected';
  stateAt: number | null;
  reviewNote: string | null;
  submissionId: string | null;
  communityId: string | null;
  licence: string | null;
  credit: string | null;
  preview: {
    send: { name: string; entries: SendPlace[] } | null;
    unlinked: { place: string; productId: string; name: string; waiting: boolean }[];
    reasons: CoreMessage[];
  };
  offers: {
    key: string;
    field: 'name' | 'number' | 'label' | 'kind' | 'note' | 'add' | 'remove';
    place: string | null;
    mine: string | null;
    catalog: string | null;
  }[];
  /** On a linked series: what you changed that could be suggested (SR6d). */
  corrections: {
    key: string;
    kind: 'name' | 'number' | 'label' | 'kind' | 'note' | 'cars' | 'new' | 'remove';
    place: string | null;
    mine: string | null;
    catalog: string | null;
  }[];
  /** Corrections hidden by Don't suggest. */
  dismissed: number;
  lookupOn: boolean;
  submitOn: boolean;
  submitterName: string | null;
}

type Correction = SeriesCatalogView['corrections'][number];

/** A send id: one per send, reused when the same send is tried again (the catalog answers it once). */
const newSendId = () => `web-${crypto.randomUUID()}`;

export function SeriesCatalogCard({
  collectionId,
  seriesId,
  seriesName,
  canEdit,
}: {
  collectionId: string;
  seriesId: string;
  seriesName: string;
  canEdit: boolean;
}) {
  const { t } = useTranslation('series');
  const queryClient = useQueryClient();
  const path = inCollection(collectionId, `/series/${seriesId}/catalog`);
  const queryKey = [collectionId, 'series', seriesId, 'catalog'];
  const card = useQuery({ queryKey, queryFn: () => api<SeriesCatalogView>(path) });
  const [busy, setBusy] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [linking, setLinking] = useState(false);
  const [correcting, setCorrecting] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());

  // Opening the page asks once for the answers to what was sent: the series, or cars in it sent
  // on their own (an approved car goes with its place only once RailTally hears so). Never in the
  // background.
  const asked = useRef(false);
  useEffect(() => {
    const now = card.data;
    const waiting = now?.state === 'submitted' || now?.preview.unlinked.some((u) => u.waiting);
    if (!now || asked.current || !canEdit || !now.lookupOn || !waiting) return;
    asked.current = true;
    api<SeriesCatalogView>(`${path}/check`, { method: 'POST', body: {} })
      .then(async (next) => {
        queryClient.setQueryData([collectionId, 'series', seriesId, 'catalog'], next);
        if (next.state !== now.state) await queryClient.invalidateQueries({ queryKey: [collectionId, 'series'] });
      })
      // Quietly: the card still offers Check for an answer. Part of the check may have been taken
      // in before it failed, so the card is read again (Codex review of 39d6929).
      .catch(() => queryClient.invalidateQueries({ queryKey: [collectionId, 'series'] }));
  }, [card.data, canEdit, path, collectionId, seriesId, queryClient]);

  // A send window whose series can't be sent any more (the card changed under it) closes, rather
  // than waiting hidden to open later (Antigravity review of 5325494).
  const cantSend = card.data !== undefined && !card.data.preview.send;
  useEffect(() => {
    if (cantSend) setSending(false);
  }, [cantSend]);

  const c = card.data;
  if (!c) return null;
  const show =
    c.offers.length > 0 || c.state !== 'none' || c.communityId !== null || (canEdit && (c.submitOn || c.lookupOn));
  if (!show) return null;

  /** Runs an action on the card; the card it answers with, or null when it failed (and said so). */
  const act = async (name: string, sub: string, body?: unknown): Promise<SeriesCatalogView | null> => {
    setBusy(name);
    try {
      const next = await api<SeriesCatalogView & { update?: { outcome: string; offers: number } }>(`${path}/${sub}`, {
        method: 'POST',
        body: body ?? {},
      });
      queryClient.setQueryData(queryKey, next);
      if (next.update)
        notifications.show({
          message:
            next.update.outcome === 'current'
              ? t('catalog.upToDate')
              : t('catalog.updated', { count: next.update.offers }),
        });
      // An answer or Apply can change the series' names and numbers.
      await queryClient.invalidateQueries({ queryKey: [collectionId, 'series'], exact: false });
      await queryClient.invalidateQueries({ queryKey: [collectionId, 'reference', 'series'] });
      return next;
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('catalog.failed') });
      // Part of it may have been taken in before it failed (a check's series answer, say): read the
      // card again so it doesn't show a state that's gone (Codex review of 39d6929).
      await queryClient.invalidateQueries({ queryKey: [collectionId, 'series'], exact: false });
      return null;
    } finally {
      setBusy(null);
    }
  };

  const checkButton = canEdit && c.lookupOn && (
    <Button size="xs" variant="default" loading={busy === 'check'} onClick={() => act('check', 'check')}>
      {t('catalog.checkAnswer')}
    </Button>
  );
  const fieldName = (o: SeriesCatalogView['offers'][number]) =>
    o.field === 'add'
      ? t('catalog.offerAdd', { place: o.place })
      : o.field === 'remove'
        ? t('catalog.offerRemove', { place: o.place })
        : o.place
          ? t('catalog.offerPlace', { place: o.place, field: t(`catalog.fields.${o.field}`) })
          : t('catalog.fields.name');
  const correctionText = (x: Correction) => {
    if (x.kind === 'new')
      return x.mine
        ? t('catalog.correction.newWithNote', { place: x.place, note: x.mine })
        : t('catalog.correction.new', { place: x.place });
    if (x.kind === 'remove') return t('catalog.correction.remove', { place: x.place });
    if (x.kind === 'cars') return t('catalog.correction.cars', { place: x.place, count: Number(x.mine) });
    const value = (v: string | null) =>
      v === null || v === ''
        ? t('catalog.empty')
        : x.kind === 'kind'
          ? t(`catalog.kinds.${v}`, { defaultValue: v })
          : v;
    return t('catalog.correction.field', {
      what: x.place
        ? t('catalog.offerPlace', { place: x.place, field: t(`catalog.fields.${x.kind}`) })
        : t('catalog.fields.name'),
      mine: value(x.mine),
      catalog: value(x.catalog),
    });
  };
  const valueText = (o: SeriesCatalogView['offers'][number], v: string | null) =>
    v === null || v === '' ? t('catalog.empty') : o.field === 'kind' ? t(`catalog.kinds.${v}`, { defaultValue: v }) : v;

  let body: React.ReactNode;
  if (c.state === 'submitted') {
    body = (
      <Group justify="space-between">
        <Text size="sm">{t('catalog.waiting')}</Text>
        {checkButton}
      </Group>
    );
  } else if (c.communityId) {
    body = (
      <Stack gap="xs">
        <Text size="sm">{c.state === 'approved' ? t('catalog.published') : t('catalog.linked')}</Text>
        {c.credit && (
          <Text size="xs" c="dimmed">
            {t('catalog.credit', { credit: c.credit })}
          </Text>
        )}
        {c.state === 'rejected' ? (
          <Alert color="orange" variant="light">
            {c.reviewNote
              ? t('catalog.correctionRejectedNote', { note: c.reviewNote })
              : t('catalog.correctionRejected')}
          </Alert>
        ) : (
          c.reviewNote && <Text size="sm">{t('catalog.reviewNote', { note: c.reviewNote })}</Text>
        )}
        {canEdit && c.lookupOn && (
          <Group>
            <Button size="xs" variant="default" loading={busy === 'updates'} onClick={() => act('updates', 'updates')}>
              {t('catalog.checkUpdates')}
            </Button>
          </Group>
        )}
        {c.offers.length > 0 && <Text size="sm">{t('catalog.offersIntro')}</Text>}
        {c.offers.map((o) => (
          <Group key={o.key} justify="space-between" wrap="nowrap" align="flex-start">
            <div>
              <Text size="sm" fw={500}>
                {fieldName(o)}
              </Text>
              {o.field !== 'add' && o.field !== 'remove' && (
                <>
                  <Text size="sm">{t('catalog.theirs', { value: valueText(o, o.catalog) })}</Text>
                  <Text size="sm" c="dimmed">
                    {t('catalog.yours', { value: valueText(o, o.mine) })}
                  </Text>
                </>
              )}
            </div>
            {canEdit && (
              <Group gap="xs" wrap="nowrap">
                <Button
                  size="xs"
                  loading={busy === `apply:${o.key}`}
                  onClick={() => act(`apply:${o.key}`, 'offers', { key: o.key, choice: 'apply' })}
                >
                  {t('catalog.apply')}
                </Button>
                <Button
                  size="xs"
                  variant="default"
                  loading={busy === `keep:${o.key}`}
                  onClick={() => act(`keep:${o.key}`, 'offers', { key: o.key, choice: 'keep' })}
                >
                  {t('catalog.keepMine')}
                </Button>
              </Group>
            )}
          </Group>
        ))}
        {c.submitOn && c.corrections.length > 0 && (
          <>
            <Text size="sm">{t('catalog.correctionsIntro')}</Text>
            {c.corrections.map((x) => (
              <Group key={x.key} justify="space-between" wrap="nowrap" align="flex-start">
                {canEdit ? (
                  <Checkbox
                    size="sm"
                    label={correctionText(x)}
                    checked={picked.has(x.key)}
                    onChange={(e) => {
                      const on = e.currentTarget.checked;
                      setPicked((p) => {
                        const next = new Set(p);
                        on ? next.add(x.key) : next.delete(x.key);
                        return next;
                      });
                    }}
                  />
                ) : (
                  <Text size="sm">{correctionText(x)}</Text>
                )}
                {canEdit && (
                  <Button
                    size="xs"
                    variant="subtle"
                    loading={busy === `dismiss:${x.key}`}
                    onClick={() => act(`dismiss:${x.key}`, 'corrections/dismiss', { key: x.key })}
                  >
                    {t('catalog.dontSuggest')}
                  </Button>
                )}
              </Group>
            ))}
            {canEdit && (
              <Group>
                <Button
                  size="xs"
                  disabled={!c.corrections.some((x) => picked.has(x.key))}
                  onClick={() => setCorrecting(true)}
                >
                  {t('catalog.suggest')}
                </Button>
              </Group>
            )}
          </>
        )}
        {c.submitOn && canEdit && c.dismissed > 0 && (
          <Group>
            <Button
              size="xs"
              variant="subtle"
              loading={busy === 'show-again'}
              onClick={() => act('show-again', 'corrections/show-again')}
            >
              {t('catalog.showDismissed', { count: c.dismissed })}
            </Button>
          </Group>
        )}
      </Stack>
    );
  } else {
    body = (
      <Stack gap="xs">
        {c.state === 'rejected' && (
          <Alert color="orange" variant="light">
            {c.reviewNote ? t('catalog.rejectedNote', { note: c.reviewNote }) : t('catalog.rejected')}
          </Alert>
        )}
        <Text size="sm">{c.submitOn ? t('catalog.intro') : t('catalog.introLink')}</Text>
        {c.submitOn && c.preview.reasons.length > 0 && (
          <List size="sm">
            {c.preview.reasons.map((r) => (
              <List.Item key={r.key}>{coreMessageText(r)}</List.Item>
            ))}
          </List>
        )}
        {canEdit && (c.submitOn || c.lookupOn) && (
          <Group gap="xs">
            {c.submitOn && (
              <Button
                size="xs"
                disabled={!c.preview.send}
                loading={busy === 'check'}
                onClick={async () => {
                  // Cars sent on their own may have been approved since: hear about them first. If
                  // that fails (said in a message), or the series can't be sent now, no window opens
                  // (Codex and Antigravity reviews of 5325494).
                  if (c.lookupOn && c.preview.unlinked.some((u) => u.waiting)) {
                    const next = await act('check', 'check');
                    if (!next?.preview.send) return;
                  }
                  setSending(true);
                }}
              >
                {c.state === 'rejected' ? t('catalog.sendAgain') : t('catalog.send')}
              </Button>
            )}
            {c.lookupOn && (
              <Button size="xs" variant="default" onClick={() => setLinking(true)}>
                {t('catalog.linkButton')}
              </Button>
            )}
          </Group>
        )}
      </Stack>
    );
  }

  return (
    <>
      <Card
        title={t('catalog.title')}
        action={
          c.state === 'submitted' ? (
            <Badge variant="light">{t('catalog.badgeWaiting')}</Badge>
          ) : c.offers.length > 0 ? (
            <Badge variant="light" color="orange">
              {t('catalog.badgeOffers', { count: c.offers.length })}
            </Badge>
          ) : undefined
        }
      >
        {body}
      </Card>
      {linking && (
        <FindSeriesModal
          collectionId={collectionId}
          link={{
            seriesId,
            name: seriesName,
            onLinked: (next) => {
              queryClient.setQueryData(queryKey, next);
              setLinking(false);
              notifications.show({ color: 'green', message: t('catalog.linkedDone') });
            },
          }}
          onClose={() => setLinking(false)}
        />
      )}
      {correcting && (
        <SendSeriesModal
          path={path}
          card={c}
          keys={c.corrections.map((x) => x.key).filter((k) => picked.has(k))}
          onClose={() => setCorrecting(false)}
          onSent={(next) => {
            queryClient.setQueryData(queryKey, next);
            setCorrecting(false);
            setPicked(new Set());
            notifications.show({ color: 'green', message: t('catalog.sent') });
          }}
        />
      )}
      {sending && (
        <SendSeriesModal
          path={path}
          card={c}
          onClose={() => setSending(false)}
          onSent={(next) => {
            queryClient.setQueryData(queryKey, next);
            setSending(false);
            notifications.show({ color: 'green', message: t('catalog.sent') });
          }}
        />
      )}
    </>
  );
}

/** What goes (each place, and which cars are linked), what stays, the source note and, on the first send, the name. */
function SendSeriesModal({
  path,
  card,
  keys,
  onClose,
  onSent,
}: {
  path: string;
  card: SeriesCatalogView;
  /** Suggest these corrections instead of sending the series. */
  keys?: string[];
  onClose: () => void;
  onSent: (card: SeriesCatalogView) => void;
}) {
  const { t } = useTranslation(['series', 'items', 'common']);
  // Kept for this dialog: trying again after a failed or timed-out send reuses it.
  const [sendId] = useState(newSendId);
  const [sourceNote, setSourceNote] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const firstSend = !card.submitterName;
  const refreshInstall = useRefreshInstallSettings();
  const send = card.preview.send;
  if (!send && !keys) return null;
  const linked = send?.entries.filter((e) => e.productIds.length > 0).length ?? 0;
  const waiting = card.preview.unlinked.filter((u) => u.waiting);
  const own = card.preview.unlinked.filter((u) => !u.waiting);
  const withNotes = send?.entries.filter((e) => e.note) ?? [];

  const go = async () => {
    setBusy(true);
    setProblems([]);
    try {
      const next = await api<SeriesCatalogView>(`${path}/${keys ? 'corrections' : 'send'}`, {
        method: 'POST',
        body: {
          ...(keys ? { keys } : {}),
          sendId,
          sourceNote: sourceNote.trim() || null,
          ...(firstSend ? { displayName: displayName.trim(), agreeCc0: agree } : {}),
        },
      });
      if (firstSend) await refreshInstall();
      onSent(next);
    } catch (err) {
      if (err instanceof ApiError && Array.isArray(err.details.problems)) {
        // The catalog's own reasons (its English): shown as they came.
        setProblems(
          (err.details.problems as { message?: unknown }[])
            .map((p) => (typeof p.message === 'string' ? p.message : ''))
            .filter(Boolean),
        );
      }
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('catalog.failed') });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal opened onClose={onClose} title={keys ? t('catalog.suggestTitle') : t('catalog.sendTitle')} size="lg">
      <Stack gap="sm">
        <Text size="sm">{keys ? t('catalog.suggestIntro', { count: keys.length }) : t('catalog.sendIntro')}</Text>
        {send && !keys && (
          <>
            <Text size="sm" fw={500}>
              {t('catalog.whatGoes', { name: send.name, count: send.entries.length })}
            </Text>
            <Text size="sm">{t('catalog.linkedCount', { count: linked, total: send.entries.length })}</Text>
            {withNotes.length > 0 && (
              <>
                <Text size="sm">{t('catalog.notesGo')}</Text>
                <List size="sm">
                  {withNotes.map((e) => (
                    <List.Item key={`${e.position}:${e.label}`}>
                      {e.number ? `#${e.number} ${e.label}` : e.label}: {e.note}
                    </List.Item>
                  ))}
                </List>
              </>
            )}
          </>
        )}
        {!keys && waiting.length > 0 && (
          <>
            <Text size="sm">{t('catalog.waitingIntro', { count: waiting.length })}</Text>
            <List size="sm">
              {waiting.map((u) => (
                <List.Item key={`${u.place}:${u.productId}`}>
                  {u.place}: {u.name}
                </List.Item>
              ))}
            </List>
          </>
        )}
        {!keys && own.length > 0 && (
          <>
            <Text size="sm">{t('catalog.unlinkedIntro')}</Text>
            <List size="sm">
              {own.map((u) => (
                <List.Item key={`${u.place}:${u.productId}`}>
                  {u.place}: {u.name}
                </List.Item>
              ))}
            </List>
          </>
        )}
        <Text size="sm" c="dimmed">
          {t('catalog.neverSent')}
        </Text>
        <Textarea
          label={t('items:catalogCard.sourceNote')}
          description={t('catalog.sourceNoteHint')}
          maxLength={500}
          autosize
          minRows={2}
          value={sourceNote}
          onChange={(e) => setSourceNote(e.currentTarget.value)}
        />
        {firstSend && (
          <>
            <TextInput
              label={t('items:catalogCard.displayName')}
              description={t('items:catalogCard.displayNameHint')}
              maxLength={60}
              required
              value={displayName}
              onChange={(e) => setDisplayName(e.currentTarget.value)}
            />
            <Checkbox
              label={
                <>
                  {t('items:catalogCard.agreeCc0')}{' '}
                  <Anchor href="https://creativecommons.org/publicdomain/zero/1.0/" target="_blank" rel="noreferrer">
                    {t('items:catalogCard.cc0')}
                  </Anchor>
                </>
              }
              checked={agree}
              onChange={(e) => setAgree(e.currentTarget.checked)}
            />
          </>
        )}
        {problems.length > 0 && (
          <Alert color="red" title={t('items:catalogCard.refused')}>
            <List size="sm">
              {problems.map((p) => (
                <List.Item key={p}>{p}</List.Item>
              ))}
            </List>
          </Alert>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            {t('common:cancel')}
          </Button>
          <Button onClick={go} loading={busy} disabled={firstSend && (!displayName.trim() || !agree)}>
            {keys ? t('catalog.suggest') : t('catalog.sendButton')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
