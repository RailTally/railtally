// Sending your own photos of a product to the community catalog (docs/community-catalog.md §6.9).
// Shown on the item page's catalog card once the product is in the catalog. Never sent by
// default, never in bulk: each photo is picked, previewed and agreed to as CC0 on its own. The
// catalog looks at every photo before anyone sees it.

import { Alert, Badge, Button, Checkbox, Group, Image, Modal, Stack, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, api } from '../lib/api.ts';
import { useRefreshInstallSettings } from '../lib/queries.ts';
import { fileUrl } from './Attachments.tsx';
import { CatalogNameFields, useFirstSendName } from './CatalogName.tsx';
import { Card } from './Facts.tsx';

export interface CatalogPhotosView {
  catalogId: string | null;
  photos: {
    attachmentId: string;
    itemId: string;
    sizeBytes: number;
    widthPx: number | null;
    heightPx: number | null;
    state: 'pending' | 'approved' | 'rejected' | 'removed' | null;
    note: string | null;
    blocked: 'too_big' | 'not_cleaned' | 'waiting' | 'approved' | 'removed' | null;
  }[];
  submitOn: boolean;
  submitterName: string | null;
}

const newSendId = () => `web-${crypto.randomUUID()}`;

export function CatalogPhotos({
  collectionId,
  productId,
  canEdit,
}: {
  collectionId: string;
  productId: string;
  canEdit: boolean;
}) {
  const { t } = useTranslation(['items', 'common']);
  const queryClient = useQueryClient();
  const path = `/api/collections/${collectionId}/products/${productId}/catalog/photos`;
  const key = [collectionId, 'product', productId, 'catalog-photos'];
  const view = useQuery({ queryKey: key, queryFn: () => api<CatalogPhotosView>(path), enabled: canEdit });
  const [sending, setSending] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const v = view.data;
  if (!canEdit || !v || !v.catalogId || !v.submitOn || v.photos.length === 0) return null;

  const check = async () => {
    setChecking(true);
    try {
      queryClient.setQueryData(key, await api<CatalogPhotosView>(`${path}/check`, { method: 'POST', body: {} }));
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('catalogPhotos.failed') });
    } finally {
      setChecking(false);
    }
  };
  const picked = v.photos.find((p) => p.attachmentId === sending);
  const waiting = v.photos.some((p) => p.state === 'pending');

  return (
    <>
      <Card title={t('catalogPhotos.title')}>
        <Stack gap="xs">
          <Text size="sm">{t('catalogPhotos.intro')}</Text>
          {v.photos.map((p) => (
            <Group key={p.attachmentId} justify="space-between" wrap="nowrap" align="center">
              <Group gap="sm" wrap="nowrap">
                <Image
                  src={fileUrl(collectionId, p.attachmentId, true)}
                  alt={t('catalogPhotos.thumbAlt')}
                  w={64}
                  h={48}
                  fit="cover"
                  radius="sm"
                />
                <div>
                  {p.state === 'pending' && <Badge variant="light">{t('catalogPhotos.waiting')}</Badge>}
                  {p.state === 'approved' && (
                    <Badge variant="light" color="green">
                      {t('catalogPhotos.approved')}
                    </Badge>
                  )}
                  {p.state === 'rejected' && (
                    <Text size="sm" c="orange">
                      {p.note ? t('catalogPhotos.rejectedNote', { note: p.note }) : t('catalogPhotos.rejected')}
                    </Text>
                  )}
                  {p.state === 'removed' && <Text size="sm">{t('catalogPhotos.removed')}</Text>}
                  {p.blocked === 'too_big' && (
                    <Text size="sm" c="dimmed">
                      {t('catalogPhotos.tooBig')}
                    </Text>
                  )}
                  {p.blocked === 'not_cleaned' && (
                    <Text size="sm" c="dimmed">
                      {t('catalogPhotos.notCleaned')}
                    </Text>
                  )}
                </div>
              </Group>
              {p.blocked === null && (
                <Button size="xs" variant="default" onClick={() => setSending(p.attachmentId)}>
                  {p.state === 'rejected' ? t('catalogPhotos.sendAgain') : t('catalogPhotos.send')}
                </Button>
              )}
            </Group>
          ))}
          {waiting && (
            <Group>
              <Button size="xs" variant="default" loading={checking} onClick={check}>
                {t('catalogPhotos.check')}
              </Button>
            </Group>
          )}
        </Stack>
      </Card>
      {picked && (
        <SendPhotoModal
          collectionId={collectionId}
          path={path}
          attachmentId={picked.attachmentId}
          view={v}
          onClose={() => setSending(null)}
          onSent={(next) => {
            queryClient.setQueryData(key, next);
            setSending(null);
            notifications.show({ color: 'green', message: t('catalogPhotos.sent') });
          }}
        />
      )}
    </>
  );
}

function SendPhotoModal({
  collectionId,
  path,
  attachmentId,
  view,
  onClose,
  onSent,
}: {
  collectionId: string;
  path: string;
  attachmentId: string;
  view: CatalogPhotosView;
  onClose: () => void;
  onSent: (next: CatalogPhotosView) => void;
}) {
  const { t } = useTranslation(['items', 'common']);
  // Kept for this dialog: trying again after a failed send reuses it.
  const [sendId] = useState(newSendId);
  const [mine, setMine] = useState(false);
  const [busy, setBusy] = useState(false);
  const name = useFirstSendName();
  const firstSend = !view.submitterName;
  const refreshInstall = useRefreshInstallSettings();

  const send = async () => {
    setBusy(true);
    try {
      const next = await api<CatalogPhotosView>(`${path}/send`, {
        method: 'POST',
        body: { sendId, attachmentId, photoConsent: true, ...(firstSend ? name.payload : {}) },
      });
      if (firstSend) await refreshInstall();
      onSent(next);
    } catch (err) {
      if (name.noteRefusal(err)) return;
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('catalogPhotos.failed') });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal opened onClose={onClose} title={t('catalogPhotos.sendTitle')} size="lg">
      <Stack gap="sm">
        <Image
          src={fileUrl(collectionId, attachmentId)}
          alt={t('catalogPhotos.previewAlt')}
          mah={320}
          fit="contain"
          radius="sm"
        />
        <Text size="sm">{t('catalogPhotos.whatGoes')}</Text>
        <Alert variant="light" color="blue">
          {t('catalogPhotos.checkContents')}
        </Alert>
        <Text size="sm" c="dimmed">
          {t('catalogPhotos.permanent')}
        </Text>
        <Checkbox
          label={t('catalogPhotos.consent')}
          checked={mine}
          onChange={(e) => setMine(e.currentTarget.checked)}
        />
        {firstSend && <CatalogNameFields ctrl={name} path={path} />}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            {t('common:cancel')}
          </Button>
          <Button onClick={send} loading={busy} disabled={!mine || (firstSend && !name.ready)}>
            {t('catalogPhotos.sendButton')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
