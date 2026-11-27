// "Ready for a show?" on the Home page (roadmap 3.2, decided 2026-11-27): what's in this
// device's offline copy, and Prepare for show, a small wizard that shows how much will be
// downloaded and asks whether to include photos. Works offline too (it reads the copy
// from the device). The daily quiet refresh lives in useOfflineRefresh (Shell).

import { Alert, Button, Group, Loader, Modal, Paper, Progress, Stack, Switch, Text, Title } from '@mantine/core';
import { useNetwork } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import { IconArrowRight, IconCloudDownload, IconInfoCircle } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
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

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const when = (ms: number) =>
  new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export function ShowPrepCard({ collectionId }: { collectionId: string }) {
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
          <Title order={5}>Ready for a show?</Title>
          {copy.isLoading ? (
            <Loader size="xs" />
          ) : c ? (
            <Text size="sm">
              This device has an offline copy: {plural(c.snapshot.items.length, 'item')}
              {c.withPhotos ? `, ${plural(c.photoCount, 'photo')}` : ', no photos'} ({formatBytes(c.bytes)}). Updated{' '}
              {when(c.preparedAt)}.
            </Text>
          ) : (
            <Text size="sm" c="dimmed">
              Copy your owned items, preorders and wishlist onto this device, so you can check them at a train show with
              no signal.
            </Text>
          )}
          {c && (
            <Text size="xs" c="dimmed">
              It updates itself once a day while RailTally is open online.
            </Text>
          )}
          {outbox.waiting > 0 && (
            <Text size="sm" fw={500} mt={4}>
              {outbox.waiting} show purchase{outbox.waiting === 1 ? '' : 's'} waiting to sync
              {online ? '' : ' (they send when you have signal)'}.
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
                notifications.show({ message: 'Offline copy removed from this device.' });
              }}
            >
              Remove
            </Button>
          )}
          {/* Download first, then show mode (the copy has to be on the phone before the show). */}
          <Button
            variant={c ? 'light' : 'filled'}
            leftSection={<IconCloudDownload size={16} />}
            disabled={!online}
            onClick={() => setWizard(true)}
            title={online ? undefined : 'Needs a connection'}
          >
            {c ? 'Update now' : 'Prepare for show'}
          </Button>
          {(c || online) && (
            <Button
              component={Link}
              to={`/c/${collectionId}/show`}
              variant={c ? 'filled' : 'light'}
              rightSection={<IconArrowRight size={16} />}
            >
              Open show mode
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
  const [snapshot, setSnapshot] = useState<ShowSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [withPhotos, setWithPhotos] = useState(previous?.withPhotos ?? true);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);

  useEffect(() => {
    fetchShowSnapshot(collectionId)
      .then(setSnapshot)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not reach RailTally.'));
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
      notifications.show({ color: 'rtgreen', message: 'Ready for the show: your offline copy is on this device.' });
      onDone(copy);
    } catch {
      setProgress(null);
      setError('Something went wrong saving the offline copy. Try again on a steady connection.');
    }
  };

  return (
    <Modal opened onClose={progress ? () => {} : onClose} title="Prepare for show" withCloseButton={!progress}>
      <Stack>
        {error && (
          <Text c="red" size="sm">
            {error}
          </Text>
        )}
        {!snapshot && !error && <Loader size="sm" />}
        {snapshot && (
          <>
            <Text size="sm">
              This copies {counts[0]} owned, {counts[1]} preordered and {counts[2]} wishlist items onto this device:
              names, makers, catalog and road numbers, wishlist max prices and barcodes.
            </Text>
            <Switch
              checked={withPhotos}
              onChange={(e) => setWithPhotos(e.currentTarget.checked)}
              disabled={!!progress}
              label="Include photos"
              description={
                photoCount
                  ? `A small picture of ${plural(photoCount, 'item')}, about ${formatBytes(photoCount * TYPICAL_THUMB_BYTES)}. Handy for recognising a car at a glance.`
                  : 'None of these items has a photo yet.'
              }
            />
            <Alert color="gray" variant="light" icon={<IconInfoCircle size={18} />} py={6}>
              <Text size="xs">
                Best done on Wi-Fi before you leave. The copy stays on this device only and updates itself once a day
                while RailTally is open online.
              </Text>
            </Alert>
            {progress && (
              <div>
                <Progress value={progress.total ? (progress.done / progress.total) * 100 : 100} animated />
                <Text size="xs" c="dimmed" mt={4}>
                  {progress.total ? `Photos: ${progress.done} of ${progress.total}` : 'Saving…'}
                </Text>
              </div>
            )}
            <Group justify="flex-end">
              <Button variant="default" onClick={onClose} disabled={!!progress}>
                Cancel
              </Button>
              <Button onClick={start} loading={!!progress}>
                {previous ? 'Update offline copy' : 'Download'}
              </Button>
            </Group>
          </>
        )}
      </Stack>
    </Modal>
  );
}
