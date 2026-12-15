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
import { Card } from './Facts.tsx';
import { FindSeriesModal } from './FindSeriesModal.tsx';

interface SendPlace {
  number: string | null;
  label: string;
  kind: 'regular' | 'special';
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
    unlinked: { place: string; productId: string; name: string }[];
    reasons: CoreMessage[];
  };
  offers: {
    key: string;
    field: 'name' | 'number' | 'label' | 'kind' | 'note';
    place: string | null;
    mine: string | null;
    catalog: string | null;
  }[];
  lookupOn: boolean;
  submitOn: boolean;
  submitterName: string | null;
}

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

  // Opening the page asks once for the answer to what was sent. Never in the background.
  const asked = useRef(false);
  useEffect(() => {
    const now = card.data;
    if (!now || asked.current || !canEdit || !now.lookupOn || now.state !== 'submitted') return;
    asked.current = true;
    api<SeriesCatalogView>(`${path}/check`, { method: 'POST', body: {} })
      .then(async (next) => {
        queryClient.setQueryData([collectionId, 'series', seriesId, 'catalog'], next);
        if (next.state !== now.state) await queryClient.invalidateQueries({ queryKey: [collectionId, 'series'] });
      })
      // Quietly: the card still offers Check for an answer.
      .catch(() => undefined);
  }, [card.data, canEdit, path, collectionId, seriesId, queryClient]);

  const c = card.data;
  if (!c) return null;
  const show =
    c.offers.length > 0 || c.state !== 'none' || c.communityId !== null || (canEdit && (c.submitOn || c.lookupOn));
  if (!show) return null;

  const act = async (name: string, sub: string, body?: unknown) => {
    setBusy(name);
    try {
      const next = await api<SeriesCatalogView>(`${path}/${sub}`, { method: 'POST', body: body ?? {} });
      queryClient.setQueryData(queryKey, next);
      // An answer or Apply can change the series' names and numbers.
      await queryClient.invalidateQueries({ queryKey: [collectionId, 'series'], exact: false });
      await queryClient.invalidateQueries({ queryKey: [collectionId, 'reference', 'series'] });
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('catalog.failed') });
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
    o.place
      ? t('catalog.offerPlace', { place: o.place, field: t(`catalog.fields.${o.field}`) })
      : t('catalog.fields.name');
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
        {c.reviewNote && <Text size="sm">{t('catalog.reviewNote', { note: c.reviewNote })}</Text>}
        {c.offers.length > 0 && <Text size="sm">{t('catalog.offersIntro')}</Text>}
        {c.offers.map((o) => (
          <Group key={o.key} justify="space-between" wrap="nowrap" align="flex-start">
            <div>
              <Text size="sm" fw={500}>
                {fieldName(o)}
              </Text>
              <Text size="sm">{t('catalog.theirs', { value: valueText(o, o.catalog) })}</Text>
              <Text size="sm" c="dimmed">
                {t('catalog.yours', { value: valueText(o, o.mine) })}
              </Text>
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
              <Button size="xs" disabled={!c.preview.send} onClick={() => setSending(true)}>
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
  onClose,
  onSent,
}: {
  path: string;
  card: SeriesCatalogView;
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
  const send = card.preview.send;
  if (!send) return null;
  const linked = send.entries.filter((e) => e.productIds.length > 0).length;

  const go = async () => {
    setBusy(true);
    setProblems([]);
    try {
      const next = await api<SeriesCatalogView>(`${path}/send`, {
        method: 'POST',
        body: {
          sendId,
          sourceNote: sourceNote.trim() || null,
          ...(firstSend ? { displayName: displayName.trim(), agreeCc0: agree } : {}),
        },
      });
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
    <Modal opened onClose={onClose} title={t('catalog.sendTitle')} size="lg">
      <Stack gap="sm">
        <Text size="sm">{t('catalog.sendIntro')}</Text>
        <Text size="sm" fw={500}>
          {t('catalog.whatGoes', { name: send.name, count: send.entries.length })}
        </Text>
        <Text size="sm">{t('catalog.linkedCount', { count: linked, total: send.entries.length })}</Text>
        {card.preview.unlinked.length > 0 && (
          <>
            <Text size="sm">{t('catalog.unlinkedIntro')}</Text>
            <List size="sm">
              {card.preview.unlinked.map((u) => (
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
            {t('catalog.sendButton')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
