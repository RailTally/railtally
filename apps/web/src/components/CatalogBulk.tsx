// Settings → Community catalog (docs/community-catalog.md §6.2 "The bulk page", D4 S5): every
// product the collection made itself, grouped by what the catalog said. Checked 100 at a time,
// only when asked; tick some and Send selected (one batch), or show dismissed ones again.

import {
  Alert,
  Anchor,
  Badge,
  Button,
  Checkbox,
  Group,
  Modal,
  Paper,
  Stack,
  Text,
  Textarea,
  TextInput,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, api, type CoreMessage, coreMessageText, inCollection } from '../lib/api.ts';
import { useReferenceList, useRefreshInstallSettings } from '../lib/queries.ts';

export interface CatalogRow {
  productId: string;
  version: number;
  name: string;
  manufacturerId: string | null;
  catalogNumber: string | null;
  /** As delivered; shown so look-alike products (one name, many road numbers) can be told apart. */
  roadNameId: string | null;
  roadNumber: string | null;
  isPack: boolean;
  state: 'none' | 'dismissed' | 'submitted' | 'approved' | 'rejected';
  reviewNote: string | null;
  lookup: { productId: string | null } | null;
  /** False when the catalog can't be asked about it (a maker it doesn't list yet): never "checked". */
  canLookup?: boolean;
  check: {
    ok: boolean;
    problems: { productId: string; code: string; productName: string; piece: boolean; message: CoreMessage }[];
  };
}

interface BulkView {
  rows: CatalogRow[];
  lookupOn: boolean;
  submitOn: boolean;
  submitterName: string | null;
}

export type CatalogGroup = 'found' | 'ready' | 'unchecked' | 'turnedDown' | 'sent' | 'cantSend' | 'dismissed';
export const GROUPS: CatalogGroup[] = ['ready', 'unchecked', 'found', 'turnedDown', 'sent', 'cantSend', 'dismissed'];

/** Which group a product is in (the order above is the page's). */
export function groupOf(r: CatalogRow): CatalogGroup {
  if (r.state === 'submitted') return 'sent';
  if (r.state === 'dismissed') return 'dismissed';
  if (r.lookup?.productId) return 'found';
  if (!r.check.ok) return 'cantSend';
  if (r.state === 'rejected') return 'turnedDown';
  // Nothing to ask the catalog (its maker goes as a suggestion): ready to send as it is (Q4).
  return r.lookup || r.canLookup === false ? 'ready' : 'unchecked';
}

const BATCH = 100;
const newSendId = () => `web-${crypto.randomUUID()}`;

export function CatalogBulk({ collectionId }: { collectionId: string }) {
  const { t } = useTranslation('settings');
  const queryClient = useQueryClient();
  const makers = useReferenceList(collectionId, 'manufacturer', { hidden: true });
  const roads = useReferenceList(collectionId, 'road_name', { hidden: true });
  const path = inCollection(collectionId, '/catalog/products');
  const key = [collectionId, 'catalog-bulk'];
  const view = useQuery({ queryKey: key, queryFn: () => api<BulkView>(path) });
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const data = view.data;
  if (!data) return null;
  const maker = (id: string | null) => makers.data?.find((m) => m.id === id)?.name ?? null;
  // "Union Pacific 12345": only shown here, on this install. A private road name still never goes.
  const road = (r: CatalogRow) =>
    [roads.data?.find((n) => n.id === r.roadNameId)?.name, r.roadNumber].filter(Boolean).join(' ') || null;
  const byGroup = new Map<CatalogGroup, CatalogRow[]>(GROUPS.map((g) => [g, []]));
  for (const r of data.rows) byGroup.get(groupOf(r))?.push(r);
  const tickable = (g: CatalogGroup) => g === 'ready' || g === 'turnedDown' || g === 'dismissed';
  const toSend = data.rows.filter((r) => picked.has(r.productId) && ['ready', 'turnedDown'].includes(groupOf(r)));
  const toShow = data.rows.filter((r) => picked.has(r.productId) && groupOf(r) === 'dismissed');

  const fail = (err: unknown) =>
    notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('catalogBulk.failed') });
  const take = (next: BulkView) => {
    queryClient.setQueryData(key, next);
    setPicked(new Set());
  };

  // Not checked yet, and sent ones (for their answers): 100 a request, one after another.
  const check = async () => {
    const ids = data.rows.filter((r) => ['unchecked', 'sent'].includes(groupOf(r))).map((r) => r.productId);
    setBusy('check');
    try {
      for (let i = 0; i < ids.length; i += BATCH) {
        setProgress(t('catalogBulk.checking', { done: i, total: ids.length }));
        take(await api<BulkView>(`${path}/check`, { method: 'POST', body: { productIds: ids.slice(i, i + BATCH) } }));
      }
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
      setProgress(null);
    }
  };

  const showAgain = async (all: boolean) => {
    setBusy('again');
    try {
      take(
        await api<BulkView>(`${path}/show-dismissed`, {
          method: 'POST',
          body: all ? {} : { productIds: toShow.map((r) => r.productId) },
        }),
      );
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
    }
  };

  const link = async (r: CatalogRow) => {
    setBusy(`link:${r.productId}`);
    try {
      await api(inCollection(collectionId, `/products/${r.productId}/catalog/link`), {
        method: 'POST',
        body: { catalogId: r.lookup?.productId, version: r.version },
      });
      await queryClient.invalidateQueries({ queryKey: [collectionId] });
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Stack gap="md">
      <Text size="sm">{t('catalogBulk.intro')}</Text>
      {!data.lookupOn || !data.submitOn ? (
        <Alert color="gray">{t('catalogBulk.off')}</Alert>
      ) : (
        <Group gap="xs">
          <Button
            variant="default"
            loading={busy === 'check'}
            disabled={!byGroup.get('unchecked')?.length && !byGroup.get('sent')?.length}
            onClick={check}
          >
            {t('catalogBulk.check')}
          </Button>
          <Button disabled={toSend.length === 0 || toSend.length > BATCH} onClick={() => setSending(true)}>
            {t('catalogBulk.sendSelected', { count: toSend.length })}
          </Button>
          <Button
            variant="subtle"
            loading={busy === 'again'}
            disabled={!byGroup.get('dismissed')?.length}
            onClick={() => showAgain(toShow.length === 0)}
          >
            {toShow.length > 0 ? t('catalogBulk.showSelected', { count: toShow.length }) : t('catalogBulk.showAll')}
          </Button>
        </Group>
      )}
      {progress && <Text size="sm">{progress}</Text>}
      {toSend.length > BATCH && (
        <Text size="sm" c="red">
          {t('catalogBulk.tooMany', { max: BATCH })}
        </Text>
      )}

      {GROUPS.map((g) => {
        const rows = byGroup.get(g) ?? [];
        if (rows.length === 0) return null;
        return (
          <Paper key={g} withBorder p="md" radius="md">
            <Group justify="space-between" mb="xs">
              <Title order={5}>
                {t(`catalogBulk.groups.${g}`)} <Badge variant="light">{rows.length}</Badge>
              </Title>
              {tickable(g) && (
                <Anchor
                  size="sm"
                  component="button"
                  onClick={() =>
                    setPicked((s) => {
                      const next = new Set(s);
                      // Ticks the first 100 (one send); a second click unticks the same 100,
                      // even in a group of more than 100 rows.
                      const first = rows.slice(0, BATCH);
                      const all = first.every((r) => next.has(r.productId));
                      for (const r of first) all ? next.delete(r.productId) : next.add(r.productId);
                      return next;
                    })
                  }
                >
                  {t('catalogBulk.tickAll')}
                </Anchor>
              )}
            </Group>
            <Text size="xs" c="dimmed" mb="xs">
              {t(`catalogBulk.hints.${g}`)}
            </Text>
            <Stack gap={4}>
              {rows.map((r) => {
                const label = [r.name, road(r), maker(r.manufacturerId), r.catalogNumber].filter(Boolean).join(' · ');
                return (
                  <Group key={r.productId} justify="space-between" wrap="nowrap" align="flex-start">
                    <div>
                      {tickable(g) ? (
                        <Checkbox
                          label={label}
                          checked={picked.has(r.productId)}
                          onChange={(e) => {
                            const on = e.currentTarget.checked;
                            setPicked((s) => {
                              const next = new Set(s);
                              on ? next.add(r.productId) : next.delete(r.productId);
                              return next;
                            });
                          }}
                        />
                      ) : (
                        <Text size="sm">{label}</Text>
                      )}
                      {r.isPack && (
                        <Text size="xs" c="dimmed">
                          {t('catalogBulk.pack')}
                        </Text>
                      )}
                      {g === 'turnedDown' && r.reviewNote && (
                        <Text size="xs" c="orange">
                          {r.reviewNote}
                        </Text>
                      )}
                      {g === 'cantSend' &&
                        r.check.problems.map((p) => (
                          <Text size="xs" c="dimmed" key={`${p.productId}:${p.code}:${coreMessageText(p.message)}`}>
                            {p.piece ? `${p.productName}: ${coreMessageText(p.message)}` : coreMessageText(p.message)}
                          </Text>
                        ))}
                    </div>
                    {g === 'found' && data.submitOn && (
                      <Button
                        size="xs"
                        variant="default"
                        loading={busy === `link:${r.productId}`}
                        onClick={() => link(r)}
                      >
                        {t('catalogBulk.link')}
                      </Button>
                    )}
                  </Group>
                );
              })}
            </Stack>
          </Paper>
        );
      })}
      {sending && (
        <SendSelected
          path={path}
          rows={toSend}
          firstSend={!data.submitterName}
          onClose={() => setSending(false)}
          onSent={(next) => {
            take(next);
            setSending(false);
            notifications.show({ color: 'green', message: t('catalogBulk.sent') });
          }}
        />
      )}
    </Stack>
  );
}

function SendSelected({
  path,
  rows,
  firstSend,
  onClose,
  onSent,
}: {
  path: string;
  rows: CatalogRow[];
  firstSend: boolean;
  onClose: () => void;
  onSent: (next: BulkView) => void;
}) {
  const { t } = useTranslation('settings');
  // Kept for this dialog: trying again after a failed or timed-out send reuses it.
  const [sendId] = useState(newSendId);
  const refreshInstall = useRefreshInstallSettings();
  const [sourceNote, setSourceNote] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);

  const send = async () => {
    setBusy(true);
    setProblems([]);
    try {
      onSent(
        await api<BulkView>(`${path}/send`, {
          method: 'POST',
          body: {
            sendId,
            productIds: rows.map((r) => r.productId),
            sourceNote: sourceNote.trim() || null,
            ...(firstSend ? { displayName: displayName.trim(), agreeCc0: agree } : {}),
          },
        }),
      );
      if (firstSend) await refreshInstall();
    } catch (err) {
      if (err instanceof ApiError && Array.isArray(err.details.problems)) {
        // The catalog's own reasons (English), or core's, as they came.
        setProblems(
          (err.details.problems as { message?: unknown }[])
            .map((p) =>
              typeof p.message === 'string'
                ? p.message
                : typeof (p.message as CoreMessage | undefined)?.text === 'string'
                  ? coreMessageText(p.message as CoreMessage)
                  : '',
            )
            .filter(Boolean),
        );
      }
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('catalogBulk.failed') });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal opened onClose={onClose} title={t('catalogBulk.sendTitle', { count: rows.length })} size="lg">
      <Stack gap="sm">
        <Text size="sm">{t('catalogBulk.sendIntro')}</Text>
        <Text size="sm" c="dimmed">
          {t('catalogBulk.neverSent')}
        </Text>
        <Textarea
          label={t('catalogBulk.sourceNote')}
          description={t('catalogBulk.sourceNoteHint')}
          maxLength={500}
          autosize
          minRows={2}
          value={sourceNote}
          onChange={(e) => setSourceNote(e.currentTarget.value)}
        />
        {firstSend && (
          <>
            <TextInput
              label={t('catalogBulk.displayName')}
              description={t('catalogBulk.displayNameHint')}
              maxLength={60}
              required
              value={displayName}
              onChange={(e) => setDisplayName(e.currentTarget.value)}
            />
            <Checkbox
              label={t('catalogBulk.agreeCc0')}
              checked={agree}
              onChange={(e) => setAgree(e.currentTarget.checked)}
            />
          </>
        )}
        {problems.length > 0 && (
          <Alert color="red" title={t('catalogBulk.refused')}>
            {problems.map((p) => (
              <Text size="sm" key={p}>
                {p}
              </Text>
            ))}
          </Alert>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            {t('catalogBulk.cancel')}
          </Button>
          <Button onClick={send} loading={busy} disabled={firstSend && (!displayName.trim() || !agree)}>
            {t('catalogBulk.send')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
