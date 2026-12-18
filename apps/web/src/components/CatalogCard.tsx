// The community catalog card on the item page (docs/community-catalog.md §6.2, D4 S4): send a
// product the catalog doesn't have, link to the catalog's copy when it has one, dismiss, see
// the review's answer, and choose Apply / Keep mine for facts the catalog has differently.
// The rules live in core; the card only shows what the server says and asks it to act.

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
import type { Category } from '@railtally/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, api, type CoreMessage, coreMessageText, inCollection } from '../lib/api.ts';
import type { ItemView, ProductView } from '../lib/items.ts';
import { CATEGORY_LABELS } from '../lib/labels.ts';
import { formatMoney } from '../lib/money.ts';
import { useReferenceList, useRefreshInstallSettings } from '../lib/queries.ts';
import { Card } from './Facts.tsx';

export interface CatalogCardView {
  productId: string;
  source: 'local' | 'community';
  communityId: string | null;
  state: 'none' | 'dismissed' | 'submitted' | 'approved' | 'rejected';
  stateAt: number | null;
  reviewNote: string | null;
  withdrawnByCatalog: boolean;
  check: {
    ok: boolean;
    problems: { productId: string; code: string; productName: string; piece: boolean; message: CoreMessage }[];
  } | null;
  lookup: { productId: string | null; revision: number | null; similar: string[] } | null;
  offers: { field: string; mine: unknown; catalog: unknown; linksEntry?: { id: string; name: string; key: string } }[];
  /** On a copy: facts the person changed that can go as a correction. */
  corrections: { field: string; mine: unknown; catalog: unknown }[];
  /** Corrections hidden by Don't suggest (Show dismissed corrections brings them back). */
  dismissedCorrections: number;
  lookupOn: boolean;
  submitOn: boolean;
  submitterName: string | null;
}

interface Preview {
  items: {
    ref: string;
    facts?: Record<string, unknown>;
    contents?: unknown[];
    unlisted?: { field: string; text: string }[];
  }[];
  refs: Record<string, string>;
  withheld: Record<string, string[]>;
  /** A blank mark the catalog fills in with the road name's own, per product id. */
  roadMarks?: Record<string, string>;
}

const KEY_KINDS: Record<string, string> = {
  manufacturerKey: 'manufacturer',
  productLineKey: 'product_line',
  scaleKey: 'scale',
  roadNameKey: 'road_name',
  carTypeKey: 'car_type',
  prototypeModelKey: 'prototype_model',
  trackSystemKey: 'track_system',
};

/** A list entry's name in this collection, by the global key the catalog uses. */
function useKeyNames(collectionId: string) {
  const lists = {
    manufacturer: useReferenceList(collectionId, 'manufacturer', { hidden: true }),
    product_line: useReferenceList(collectionId, 'product_line', { hidden: true }),
    scale: useReferenceList(collectionId, 'scale', { hidden: true }),
    road_name: useReferenceList(collectionId, 'road_name', { hidden: true }),
    car_type: useReferenceList(collectionId, 'car_type', { hidden: true }),
    prototype_model: useReferenceList(collectionId, 'prototype_model', { hidden: true }),
    track_system: useReferenceList(collectionId, 'track_system', { hidden: true }),
  } as Record<string, ReturnType<typeof useReferenceList>>;
  return (field: string, key: string) =>
    lists[KEY_KINDS[field] ?? '']?.data?.find((r) => r.globalKey === key)?.name ?? key;
}

/** A send id: one per send, reused when the same send is tried again (the catalog answers it once). */
const newSendId = () => `web-${crypto.randomUUID()}`;

export function CatalogCard({
  collectionId,
  item,
  product,
  canEdit,
  roadName,
  offerSend = false,
  onOfferShown,
}: {
  collectionId: string;
  item: ItemView;
  product: ProductView;
  canEdit: boolean;
  roadName: (id: string | null | undefined) => string | null;
  /**
   * Just added from a box scan with "Send to the community catalog" on (2026-12-16): open the
   * Send dialog by itself once the catalog has said it doesn't have the product. It still shows
   * exactly what goes, and closing it sends nothing.
   */
  offerSend?: boolean;
  onOfferShown?: () => void;
}) {
  const { t } = useTranslation(['items', 'common']);
  const queryClient = useQueryClient();
  const keyName = useKeyNames(collectionId);
  const path = inCollection(collectionId, `/products/${product.id}/catalog`);
  const card = useQuery({
    queryKey: [collectionId, 'product', product.id, 'catalog'],
    queryFn: () => api<CatalogCardView>(path),
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [correcting, setCorrecting] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());

  // Opening the page asks the catalog once (§6.2): the answer to what was sent, or whether it
  // has this product (kept 7 days, so most visits ask nothing). Never in the background.
  const asked = useRef(false);
  // The check above has answered: a product the catalog can't look up (a maker it
  // doesn't list) still has no lookup afterwards, and may still be sent (Antigravity, c1da3fc).
  const [checked, setChecked] = useState(false);
  useEffect(() => {
    const now = card.data;
    if (!now || asked.current || !canEdit || !now.lookupOn || product.deletedAt) return;
    const wants =
      now.state === 'submitted' ||
      (now.source === 'local' && (now.state === 'none' || now.state === 'rejected') && !now.lookup);
    if (!wants) return;
    asked.current = true;
    api<CatalogCardView>(`${path}/check`, { method: 'POST', body: {} })
      .then(async (next) => {
        queryClient.setQueryData([collectionId, 'product', product.id, 'catalog'], next);
        setChecked(true);
        // A new answer can change the product too: linking makes it community, and an approved
        // correction moves it to the catalog's new revision. Refetch it, or Edit sends an old version.
        if (next.source !== now.source || next.state !== now.state)
          await queryClient.invalidateQueries({ queryKey: [collectionId, 'product', product.id] });
      })
      // Quietly: the card still offers Check the catalog to try again.
      .catch(() => undefined);
  }, [card.data, canEdit, path, product.deletedAt, product.id, collectionId, queryClient]);

  // The Send dialog opens by itself once, when asked to and the product can go.
  const offered = useRef(false);
  useEffect(() => {
    const now = card.data;
    if (!offerSend || offered.current || !now || !canEdit) return;
    if (now.source !== 'local' || now.state !== 'none' || !now.submitOn) return;
    if (!now.lookup && !checked) return;
    offered.current = true;
    onOfferShown?.();
    if (!now.lookup?.productId && now.check?.ok) setSending(true);
  }, [offerSend, card.data, canEdit, onOfferShown, checked]);

  const c = card.data;
  if (!c) return null;
  const show =
    c.offers.length > 0 ||
    (c.source === 'local' && (c.lookupOn || c.state !== 'none')) ||
    (c.source === 'community' &&
      ((c.submitOn && (c.corrections.length > 0 || (canEdit && c.dismissedCorrections > 0))) ||
        (c.state === 'approved' && !!c.reviewNote) ||
        c.state === 'submitted' ||
        c.state === 'rejected'));
  if (!show || product.deletedAt) return null;

  const valueText = (field: string, value: unknown): string => {
    if (value === null || value === undefined || value === '') return t('catalogCard.empty');
    if (typeof value === 'object' && value && 'unlisted' in value)
      return String((value as { unlisted: string }).unlisted);
    if (KEY_KINDS[field] && typeof value === 'string') return keyName(field, value);
    if (typeof value === 'boolean') return value ? t('common:yes') : t('common:no');
    if (field === 'msrp' && typeof value === 'object') {
      const m = value as { minor: number; currency: string };
      // The currency's own decimals: ¥1,234 is 1234 minor units, not 12.34 (2026-12-12).
      return formatMoney(m.minor, m.currency);
    }
    if (field === 'category' && typeof value === 'string') return CATEGORY_LABELS[value as Category] ?? value;
    if (field === 'release' && typeof value === 'object') {
      // As sent, a release also carries its label and list price (P4): "2025-06-01 · Run 3 · $32.95".
      const r = value as {
        on?: string | null;
        label?: string | null;
        msrpMinor?: number | null;
        msrpCurrency?: string | null;
      };
      const parts = [
        r.on,
        r.label,
        r.msrpMinor != null && r.msrpCurrency ? formatMoney(r.msrpMinor, r.msrpCurrency) : null,
      ].filter(Boolean);
      return parts.length > 0 ? parts.join(' · ') : t('catalogCard.empty');
    }
    if (field === 'identifiers' && Array.isArray(value))
      return (
        value.map((x: { kind: string; value: string }) => `${x.kind} ${x.value}`).join(', ') || t('catalogCard.empty')
      );
    if (typeof value === 'object') return JSON.stringify(value);
    return String(value);
  };

  const act = async (name: string, sub: string, body?: unknown) => {
    setBusy(name);
    try {
      const next = await api<CatalogCardView>(`${path}/${sub}`, { method: 'POST', body: body ?? {} });
      queryClient.setQueryData([collectionId, 'product', product.id, 'catalog'], next);
      // Linking or Apply changes the product itself.
      if (sub === 'link' || sub === 'offers' || sub === 'check')
        await queryClient.invalidateQueries({ queryKey: [collectionId, 'product', product.id] });
      // Apply can carry a road correction to items still showing the old road (their fields,
      // version and history change): refetch them, or Edit on the item hits a version conflict.
      if (sub === 'offers') {
        await queryClient.invalidateQueries({ queryKey: [collectionId, 'item'] });
        await queryClient.invalidateQueries({ queryKey: [collectionId, 'items'] });
      }
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('catalogCard.failed') });
    } finally {
      setBusy(null);
    }
  };

  const checkButton = canEdit && c.lookupOn && (
    <Button size="xs" variant="default" loading={busy === 'check'} onClick={() => act('check', 'check')}>
      {c.state === 'submitted' ? t('catalogCard.checkAnswer') : t('catalogCard.checkCatalog')}
    </Button>
  );

  let body: React.ReactNode = null;
  if (c.source === 'community') {
    body = (
      <Stack gap="xs">
        {c.state === 'approved' && c.reviewNote && (
          <Text size="sm">{t('catalogCard.reviewNote', { note: c.reviewNote })}</Text>
        )}
        {c.state === 'submitted' && (
          <Group justify="space-between">
            <Text size="sm">{t('catalogCard.correctionWaiting')}</Text>
            {checkButton}
          </Group>
        )}
        {c.state === 'rejected' && (
          <Alert color="orange" variant="light">
            {c.reviewNote
              ? t('catalogCard.correctionRejectedNote', { note: c.reviewNote })
              : t('catalogCard.correctionRejected')}
          </Alert>
        )}
        {c.offers.length > 0 && <Text size="sm">{t('catalogCard.offersIntro')}</Text>}
        {c.offers.map((o) => (
          <Group key={o.field} justify="space-between" wrap="nowrap" align="flex-start">
            <div>
              <Text size="sm" fw={500}>
                {t(`catalogCard.fields.${o.field}`, { defaultValue: o.field })}
              </Text>
              <Text size="sm">{t('catalogCard.theirs', { value: valueText(o.field, o.catalog) })}</Text>
              <Text size="sm" c="dimmed">
                {t('catalogCard.yours', { value: valueText(o.field, o.mine) })}
              </Text>
              {o.linksEntry && (
                <Text size="sm" c="dimmed">
                  {t('catalogCard.linksEntry', { name: o.linksEntry.name })}
                </Text>
              )}
            </div>
            {canEdit && (
              <Group gap="xs" wrap="nowrap">
                <Button
                  size="xs"
                  loading={busy === `apply:${o.field}`}
                  onClick={() =>
                    act(`apply:${o.field}`, 'offers', {
                      field: o.field,
                      choice: 'apply',
                      ...(o.linksEntry ? { link: { entryId: o.linksEntry.id, key: o.linksEntry.key } } : {}),
                    })
                  }
                >
                  {t('catalogCard.apply')}
                </Button>
                <Button
                  size="xs"
                  variant="default"
                  loading={busy === `keep:${o.field}`}
                  onClick={() => act(`keep:${o.field}`, 'offers', { field: o.field, choice: 'keep' })}
                >
                  {t('catalogCard.keepMine')}
                </Button>
              </Group>
            )}
          </Group>
        ))}
        {c.submitOn && c.corrections.length > 0 && (
          <>
            <Text size="sm">{t('catalogCard.correctionsIntro')}</Text>
            {c.corrections.map((o) => (
              <Group key={o.field} justify="space-between" wrap="nowrap" align="flex-start">
                <div>
                  {canEdit ? (
                    <Checkbox
                      label={t(`catalogCard.fields.${o.field}`, { defaultValue: o.field })}
                      checked={picked.has(o.field)}
                      onChange={(e) => {
                        const on = e.currentTarget.checked;
                        setPicked((p) => {
                          const next = new Set(p);
                          on ? next.add(o.field) : next.delete(o.field);
                          return next;
                        });
                      }}
                    />
                  ) : (
                    <Text size="sm" fw={500}>
                      {t(`catalogCard.fields.${o.field}`, { defaultValue: o.field })}
                    </Text>
                  )}
                  <Text size="sm">{t('catalogCard.yours', { value: valueText(o.field, o.mine) })}</Text>
                  <Text size="sm" c="dimmed">
                    {t('catalogCard.theirs', { value: valueText(o.field, o.catalog) })}
                  </Text>
                </div>
                {canEdit && (
                  <Button
                    size="xs"
                    variant="subtle"
                    loading={busy === `dismiss:${o.field}`}
                    onClick={() => act(`dismiss:${o.field}`, 'corrections/dismiss', { field: o.field })}
                  >
                    {t('catalogCard.dismissCorrection')}
                  </Button>
                )}
              </Group>
            ))}
            {canEdit && (
              <Group>
                <Button
                  size="xs"
                  disabled={!c.corrections.some((o) => picked.has(o.field))}
                  onClick={() => setCorrecting(true)}
                >
                  {t('catalogCard.suggest')}
                </Button>
              </Group>
            )}
          </>
        )}
        {c.submitOn && canEdit && c.dismissedCorrections > 0 && (
          <Group>
            <Button
              size="xs"
              variant="subtle"
              loading={busy === 'corrections-again'}
              onClick={() => act('corrections-again', 'corrections/show-again')}
            >
              {t('catalogCard.showDismissedCorrections', { count: c.dismissedCorrections })}
            </Button>
          </Group>
        )}
      </Stack>
    );
  } else if (c.withdrawnByCatalog) {
    body = <Text size="sm">{t('catalogCard.withdrawn')}</Text>;
  } else if (c.state === 'dismissed') {
    body = (
      <Group justify="space-between">
        <Text size="sm" c="dimmed">
          {t('catalogCard.dismissed')}
        </Text>
        {canEdit && (
          <Button size="xs" variant="default" loading={busy === 'again'} onClick={() => act('again', 'show-again')}>
            {t('catalogCard.showAgain')}
          </Button>
        )}
      </Group>
    );
  } else if (c.state === 'submitted') {
    body = (
      <Group justify="space-between">
        <Text size="sm">{t('catalogCard.waiting')}</Text>
        {checkButton}
      </Group>
    );
  } else {
    const found = c.lookup?.productId;
    body = (
      <Stack gap="xs">
        {c.state === 'rejected' && (
          <Alert color="orange" variant="light">
            {c.reviewNote ? t('catalogCard.rejectedNote', { note: c.reviewNote }) : t('catalogCard.rejected')}
          </Alert>
        )}
        {found ? (
          <Text size="sm">{t('catalogCard.found')}</Text>
        ) : c.lookup ? (
          <Text size="sm">{t('catalogCard.notFound')}</Text>
        ) : (
          <Text size="sm" c="dimmed">
            {t('catalogCard.notChecked')}
          </Text>
        )}
        {c.check && !c.check.ok && c.submitOn && !found && (
          <List size="sm">
            {c.check.problems.map((p) => (
              <List.Item key={`${p.productId}:${p.code}:${coreMessageText(p.message)}`}>
                {p.piece ? `${p.productName}: ${coreMessageText(p.message)}` : coreMessageText(p.message)}
              </List.Item>
            ))}
          </List>
        )}
        {canEdit && (
          <Group gap="xs">
            {found && (
              <Button
                size="xs"
                loading={busy === 'link'}
                onClick={() => act('link', 'link', { catalogId: found, version: product.version })}
              >
                {t('catalogCard.link')}
              </Button>
            )}
            {!found && c.submitOn && (
              <Button size="xs" disabled={!c.check?.ok} onClick={() => setSending(true)}>
                {c.state === 'rejected' ? t('catalogCard.sendAgain') : t('catalogCard.send')}
              </Button>
            )}
            {checkButton}
            {c.submitOn && (
              <Button size="xs" variant="subtle" loading={busy === 'dismiss'} onClick={() => act('dismiss', 'dismiss')}>
                {t('catalogCard.dismiss')}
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
        title={t('catalogCard.title')}
        action={
          c.state === 'submitted' ? (
            <Badge variant="light">{t('catalogCard.badgeWaiting')}</Badge>
          ) : c.offers.length > 0 ? (
            <Badge variant="light" color="orange">
              {t('catalogCard.badgeOffers', { count: c.offers.length })}
            </Badge>
          ) : undefined
        }
      >
        {body}
      </Card>
      {correcting && (
        <CorrectModal
          path={path}
          card={c}
          fields={c.corrections.map((o) => o.field).filter((f) => picked.has(f))}
          onClose={() => setCorrecting(false)}
          onDone={async (next, replaced) => {
            queryClient.setQueryData([collectionId, 'product', product.id, 'catalog'], next);
            setCorrecting(false);
            setPicked(new Set());
            if (replaced) {
              notifications.show({ color: 'yellow', message: replaced });
              await queryClient.invalidateQueries({ queryKey: [collectionId, 'product', product.id] });
            } else notifications.show({ color: 'green', message: t('catalogCard.correctionSent') });
          }}
        />
      )}
      {sending && (
        <SendModal
          path={path}
          card={c}
          item={item}
          product={product}
          roadName={roadName}
          valueText={valueText}
          onClose={() => setSending(false)}
          onSent={(next) => {
            queryClient.setQueryData([collectionId, 'product', product.id, 'catalog'], next);
            setSending(false);
            notifications.show({ color: 'green', message: t('catalogCard.sent') });
          }}
        />
      )}
    </>
  );
}

/** What goes and what doesn't, the as-sold note, and (on the first send) the install's name. */
function SendModal({
  path,
  card,
  item,
  product,
  roadName,
  valueText,
  onClose,
  onSent,
}: {
  path: string;
  card: CatalogCardView;
  item: ItemView;
  product: ProductView;
  roadName: (id: string | null | undefined) => string | null;
  valueText: (field: string, value: unknown) => string;
  onClose: () => void;
  onSent: (card: CatalogCardView) => void;
}) {
  const { t } = useTranslation(['items', 'common']);
  const preview = useQuery({
    queryKey: [path, 'preview'],
    queryFn: () => api<Preview>(`${path}/preview`),
    gcTime: 0,
  });
  // Kept for this dialog: trying again after a failed or timed-out send reuses it.
  const [sendId] = useState(newSendId);
  const [sourceNote, setSourceNote] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const firstSend = !card.submitterName;
  const refreshInstall = useRefreshInstallSettings();

  // The item as it arrived next to the product: what goes is the product, as sold.
  const deliveredDiffers =
    (item.deliveredRoadNameId ?? null) !== (product.factoryRoadNameId ?? null) ||
    (item.deliveredRoadNumber ?? null) !== (product.factoryRoadNumber ?? null);

  const send = async () => {
    setBusy(true);
    setProblems([]);
    try {
      const next = await api<CatalogCardView>(`${path}/send`, {
        method: 'POST',
        body: {
          sendId,
          sourceNote: sourceNote.trim() || null,
          ...(firstSend ? { displayName: displayName.trim(), agreeCc0: agree } : {}),
        },
      });
      // The first send turns on "something was sent" for the install (Settings' CC0 note).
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
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('catalogCard.failed') });
    } finally {
      setBusy(false);
    }
  };

  const mine = preview.data?.items.find((x) => preview.data?.refs[x.ref] === product.id);
  const facts = mine?.facts ?? {};
  // List entries the catalog doesn't have yet (a new maker): suggested for a reviewer to add.
  const suggested = mine?.unlisted ?? [];
  const withheld = preview.data?.withheld[product.id] ?? [];
  const roadMark = preview.data?.roadMarks?.[product.id] ?? null;
  const others = (preview.data?.items.length ?? 1) - 1;

  return (
    <Modal opened onClose={onClose} title={t('catalogCard.sendTitle')} size="lg">
      <Stack gap="sm">
        <Text size="sm">{t('catalogCard.sendIntro')}</Text>
        {preview.isError && <Alert color="red">{preview.error.message}</Alert>}
        {preview.data && (
          <>
            <Text size="sm" fw={500}>
              {t('catalogCard.whatGoes')}
            </Text>
            <Stack gap={2}>
              {Object.entries(facts)
                .filter(([k, v]) => k !== 'unlisted' && v !== null && v !== '' && !(Array.isArray(v) && v.length === 0))
                // Only said when it applies: "Only sold in a set: Yes".
                .filter(([k, v]) => !(k === 'inSetOnly' && v === false))
                .filter(([k, v]) => !(k === 'attributes' && v && typeof v === 'object' && Object.keys(v).length === 0))
                // A release with no date, label or list price: nothing to show. One with only a
                // label or price still goes, so it's listed (P4).
                .filter(([k, v]) => {
                  if (k !== 'release' || !v || typeof v !== 'object') return true;
                  const r = v as { on?: unknown; label?: unknown; msrpMinor?: unknown };
                  return r.on != null || r.label != null || r.msrpMinor != null;
                })
                .map(([k, v]) => (
                  <Text size="sm" key={k}>
                    <Text span c="dimmed">
                      {t(`catalogCard.fields.${k}`, { defaultValue: k })}:
                    </Text>{' '}
                    {valueText(k, v)}
                  </Text>
                ))}
              {roadMark && (
                <Text size="sm">
                  <Text span c="dimmed">
                    {t('catalogCard.fields.reportingMark')}:
                  </Text>{' '}
                  {t('catalogCard.roadOwnMark', { mark: roadMark })}
                </Text>
              )}
            </Stack>
            {suggested.length > 0 && (
              <Text size="sm">
                {t('catalogCard.suggested', {
                  entries: suggested
                    .map((u) => `${t(`catalogCard.fields.${u.field}`, { defaultValue: u.field })}: ${u.text}`)
                    .join(', '),
                })}
              </Text>
            )}
            {withheld.length > 0 && (
              <Text size="sm" c="dimmed">
                {t('catalogCard.leftBlank', {
                  fields: withheld.map((f) => t(`catalogCard.fields.${f}`, { defaultValue: f })).join(', '),
                })}
              </Text>
            )}
            {others > 0 && <Text size="sm">{t('catalogCard.withPieces', { count: others })}</Text>}
          </>
        )}
        <Text size="sm" c="dimmed">
          {t('catalogCard.neverSent')}
        </Text>
        <Alert variant="light" color="blue">
          {t('catalogCard.asSold')}
          {deliveredDiffers && (
            <Text size="sm" mt={4}>
              {t('catalogCard.deliveredDiffers', {
                delivered:
                  [roadName(item.deliveredRoadNameId), item.deliveredRoadNumber].filter(Boolean).join(' ') || '—',
                product:
                  [roadName(product.factoryRoadNameId), product.factoryRoadNumber].filter(Boolean).join(' ') || '—',
              })}
            </Text>
          )}
        </Alert>
        <Textarea
          label={t('catalogCard.sourceNote')}
          description={t('catalogCard.sourceNoteHint')}
          maxLength={500}
          autosize
          minRows={2}
          value={sourceNote}
          onChange={(e) => setSourceNote(e.currentTarget.value)}
        />
        {firstSend && (
          <>
            <TextInput
              label={t('catalogCard.displayName')}
              description={t('catalogCard.displayNameHint')}
              maxLength={60}
              required
              value={displayName}
              onChange={(e) => setDisplayName(e.currentTarget.value)}
            />
            <Checkbox
              label={
                <>
                  {t('catalogCard.agreeCc0')}{' '}
                  <Anchor href="https://creativecommons.org/publicdomain/zero/1.0/" target="_blank" rel="noreferrer">
                    {t('catalogCard.cc0')}
                  </Anchor>
                </>
              }
              checked={agree}
              onChange={(e) => setAgree(e.currentTarget.checked)}
            />
          </>
        )}
        {problems.length > 0 && (
          <Alert color="red" title={t('catalogCard.refused')}>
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
          <Button
            onClick={send}
            loading={busy}
            disabled={!preview.data || (firstSend && (!displayName.trim() || !agree))}
          >
            {t('catalogCard.sendButton')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

/** Suggest the ticked corrections: a source note, and the install's name on its first send. */
function CorrectModal({
  path,
  card,
  fields,
  onClose,
  onDone,
}: {
  path: string;
  card: CatalogCardView;
  fields: string[];
  onClose: () => void;
  onDone: (card: CatalogCardView, replaced: string | null) => void;
}) {
  const { t } = useTranslation(['items', 'common']);
  // Kept for this dialog: trying again after a failed or timed-out send reuses it.
  const [sendId] = useState(newSendId);
  const [sourceNote, setSourceNote] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const firstSend = !card.submitterName;
  const refreshInstall = useRefreshInstallSettings();

  const send = async () => {
    setBusy(true);
    setProblems([]);
    try {
      const next = await api<CatalogCardView>(`${path}/correct`, {
        method: 'POST',
        body: {
          sendId,
          fields,
          sourceNote: sourceNote.trim() || null,
          ...(firstSend ? { displayName: displayName.trim(), agreeCc0: agree } : {}),
        },
      });
      if (firstSend) await refreshInstall();
      onDone(next, null);
    } catch (err) {
      // The catalog merged the product into another: the copy now points there.
      if (err instanceof ApiError && err.code === 'replaced') {
        onDone(err.details as unknown as CatalogCardView, err.message);
        return;
      }
      if (err instanceof ApiError && Array.isArray(err.details.problems)) {
        setProblems(
          (err.details.problems as { message?: unknown }[])
            .map((p) => (typeof p.message === 'string' ? p.message : ''))
            .filter(Boolean),
        );
      }
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('catalogCard.failed') });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal opened onClose={onClose} title={t('catalogCard.suggestTitle')} size="lg">
      <Stack gap="sm">
        <Text size="sm">{t('catalogCard.suggestIntro')}</Text>
        <Text size="sm">{fields.map((f) => t(`catalogCard.fields.${f}`, { defaultValue: f })).join(', ')}</Text>
        <Textarea
          label={t('catalogCard.sourceNote')}
          description={t('catalogCard.sourceNoteHint')}
          maxLength={500}
          autosize
          minRows={2}
          value={sourceNote}
          onChange={(e) => setSourceNote(e.currentTarget.value)}
        />
        {firstSend && (
          <>
            <TextInput
              label={t('catalogCard.displayName')}
              description={t('catalogCard.displayNameHint')}
              maxLength={60}
              required
              value={displayName}
              onChange={(e) => setDisplayName(e.currentTarget.value)}
            />
            <Checkbox
              label={t('catalogCard.agreeCc0Full')}
              checked={agree}
              onChange={(e) => setAgree(e.currentTarget.checked)}
            />
          </>
        )}
        {problems.length > 0 && (
          <Alert color="red" title={t('catalogCard.refused')}>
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
          <Button onClick={send} loading={busy} disabled={firstSend && (!displayName.trim() || !agree)}>
            {t('catalogCard.sendButton')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
