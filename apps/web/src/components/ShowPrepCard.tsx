// "Ready for a show?" on the Home page (roadmap 3.2, decided 2026-11-27): what's in this
// device's offline copy, and Prepare for show, a small wizard that shows how much will be
// downloaded and asks whether to include photos. Works offline too (it reads the copy
// from the device). The daily quiet refresh lives in useOfflineRefresh (Shell).

import { Alert, Button, Group, Modal, Paper, Progress, Stack, Switch, Text, Title } from '@mantine/core';
import { useNetwork } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import { IconArrowRight, IconCloudDownload, IconInfoCircle } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import i18n from '../i18n/index.ts';
import { ApiError } from '../lib/api.ts';
import {
  fetchShowSnapshot,
  formatBytes,
  getOfflineCopy,
  type OfflineCopy,
  prepareForShow,
  refreshIfStale,
  removeOfflineCopy,
  type ShowSnapshot,
  TYPICAL_THUMB_BYTES,
} from '../lib/offline.ts';
import { Loading } from './Loading.tsx';
import { useOutbox } from './ShowPurchases.tsx';

export const offlineKey = (collectionId: string) => ['offline-copy', collectionId];

export function useOfflineCopy(collectionId: string) {
  return useQuery({
    queryKey: offlineKey(collectionId),
    queryFn: async () => (await getOfflineCopy(collectionId)) ?? null,
    networkMode: 'always', // it's on the device: works offline
    staleTime: Number.POSITIVE_INFINITY,
  });
}

/** Refreshes the offline copy once a day while the app is open online (Shell). */
export function useOfflineRefresh(collectionId: string) {
  const queryClient = useQueryClient();
  const { online } = useNetwork();
  useEffect(() => {
    if (!collectionId || !online) return;
    let cancelled = false;
    const run = () =>
      refreshIfStale(collectionId)
        .then((copy) => {
          if (copy && !cancelled) queryClient.setQueryData(offlineKey(collectionId), copy);
        })
        .catch(() => {}); // quiet: the button reports problems
    run();
    const timer = setInterval(run, 60 * 60 * 1000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [collectionId, online, queryClient]);
}

const when = (ms: number) =>
  new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export function ShowPrepCard({ collectionId }: { collectionId: string }) {
  const { t } = useTranslation('show');
  const copy = useOfflineCopy(collectionId);
  const { online } = useNetwork();
  const outbox = useOutbox(collectionId);
  const [wizard, setWizard] = useState(false);
  const queryClient = useQueryClient();
  const c = copy.data;

  return (
    <Paper withBorder p="md" radius="md">
      <Group justify="space-between" align="flex-start" wrap="wrap" gap="sm">
        <div style={{ flex: '1 1 260px' }}>
          <Title order={5}>{t('prep.title')}</Title>
          {copy.isLoading ? (
            <Loading size="xs" />
          ) : c ? (
            <Text size="sm">
              {t('prep.hasCopy', {
                items: t('prep.items', { count: c.snapshot.items.length }),
                photos: c.withPhotos ? t('prep.photos', { count: c.photoCount }) : t('prep.noPhotos'),
                size: formatBytes(c.bytes),
                when: when(c.preparedAt),
              })}
            </Text>
          ) : (
            <Text size="sm" c="dimmed">
              {t('prep.intro')}
            </Text>
          )}
          {c && (
            <Text size="xs" c="dimmed">
              {t('prep.autoUpdate')}
            </Text>
          )}
          {outbox.waiting > 0 && (
            <Text size="sm" fw={500} mt={4}>
              {t('prep.waiting', { count: outbox.waiting })}
              {online ? '' : t('prep.whenSignal')}.
            </Text>
          )}
        </div>
        <Group gap="xs">
          {c && online && (
            <Button
              variant="subtle"
              color="gray"
              size="xs"
              onClick={async () => {
                await removeOfflineCopy(collectionId);
                queryClient.setQueryData(offlineKey(collectionId), null);
                notifications.show({ message: t('prep.removed') });
              }}
            >
              {t('prep.remove')}
            </Button>
          )}
          {/* Download first, then show mode (the copy has to be on the phone before the show). */}
          <Button
            variant={c ? 'light' : 'filled'}
            leftSection={<IconCloudDownload size={16} />}
            disabled={!online}
            onClick={() => setWizard(true)}
            title={online ? undefined : t('prep.needsConnection')}
          >
            {c ? t('prep.updateNow') : t('prep.prepare')}
          </Button>
          {(c || online) && (
            <Button
              component={Link}
              to={`/c/${collectionId}/show`}
              variant={c ? 'filled' : 'light'}
              rightSection={<IconArrowRight size={16} />}
            >
              {t('prep.open')}
            </Button>
          )}
        </Group>
      </Group>
      {wizard && (
        <PrepareWizard
          collectionId={collectionId}
          previous={c ?? null}
          onClose={() => setWizard(false)}
          onDone={(saved) => {
            queryClient.setQueryData(offlineKey(collectionId), saved);
            setWizard(false);
          }}
        />
      )}
    </Paper>
  );
}

function PrepareWizard({
  collectionId,
  previous,
  onClose,
  onDone,
}: {
  collectionId: string;
  previous: OfflineCopy | null;
  onClose: () => void;
  onDone: (copy: OfflineCopy) => void;
}) {
  const { t } = useTranslation(['show', 'common']);
  const [snapshot, setSnapshot] = useState<ShowSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [withPhotos, setWithPhotos] = useState(previous?.withPhotos ?? true);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);

  useEffect(() => {
    fetchShowSnapshot(collectionId)
      .then(setSnapshot)
      .catch((err) => setError(err instanceof ApiError ? err.message : i18n.t('common:unreachable')));
  }, [collectionId]);

  const photoCount = snapshot ? new Set(snapshot.items.map((i) => i.photoId).filter(Boolean)).size : 0;
  const counts = snapshot
    ? (['owned', 'preordered', 'wishlist'] as const).map((s) => snapshot.items.filter((i) => i.status === s).length)
    : [0, 0, 0];

  const start = async () => {
    if (!snapshot) return;
    setProgress({ done: 0, total: 0 });
    try {
      const copy = await prepareForShow(collectionId, {
        withPhotos,
        snapshot,
        onProgress: (done, total) => setProgress({ done, total }),
      });
      notifications.show({ color: 'rtgreen', message: t('prep.ready') });
      onDone(copy);
    } catch {
      setProgress(null);
      setError(t('prep.saveFailed'));
    }
  };

  return (
    <Modal opened onClose={progress ? () => {} : onClose} title={t('prep.prepare')} withCloseButton={!progress}>
      <Stack>
        {error && (
          <Text c="red" size="sm">
            {error}
          </Text>
        )}
        {!snapshot && !error && <Loading size="sm" />}
        {snapshot && (
          <>
            <Text size="sm">{t('prep.copies', { owned: counts[0], preordered: counts[1], wishlist: counts[2] })}</Text>
            <Switch
              checked={withPhotos}
              onChange={(e) => setWithPhotos(e.currentTarget.checked)}
              disabled={!!progress}
              label={t('prep.includePhotos')}
              description={
                photoCount
                  ? t('prep.photosHint', {
                      items: t('prep.items', { count: photoCount }),
                      size: formatBytes(photoCount * TYPICAL_THUMB_BYTES),
                    })
                  : t('prep.noPhotosYet')
              }
            />
            <Alert color="gray" variant="light" icon={<IconInfoCircle size={18} />} py={6}>
              <Text size="xs">{t('prep.wifi')}</Text>
            </Alert>
            {progress && (
              <div>
                <Progress value={progress.total ? (progress.done / progress.total) * 100 : 100} animated />
                <Text size="xs" c="dimmed" mt={4}>
                  {progress.total
                    ? t('prep.photoProgress', { done: progress.done, total: progress.total })
                    : t('prep.saving')}
                </Text>
              </div>
            )}
            <Group justify="flex-end">
              <Button variant="default" onClick={onClose} disabled={!!progress}>
                {t('prep.cancel')}
              </Button>
              <Button onClick={start} loading={!!progress}>
                {previous ? t('prep.updateCopy') : t('prep.download')}
              </Button>
            </Group>
          </>
        )}
      </Stack>
    </Modal>
  );
}
