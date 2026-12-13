// Backups (roadmap 1.31), shown to the administrator in Settings. The schedule is edited as
// part of the page's single Save; "Archive now", downloads and restores act straight away.

import {
  Alert,
  Anchor,
  Button,
  Group,
  Modal,
  NumberInput,
  Paper,
  Select,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconArchive, IconUpload } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '../i18n/index.ts';
import { ApiError, api, errorMessage } from '../lib/api.ts';
import { FileButton } from './FileButton.tsx';
import { MissingFilesPanel } from './MissingFilesPanel.tsx';

export interface Schedule {
  mode: 'off' | 'daily' | 'weekly' | 'monthly' | 'custom';
  everyDays: number;
  time: string;
  keep: number;
  folder: string | null;
}

interface ArchiveInfo {
  name: string;
  sizeBytes: number;
  createdAt: number;
}

export interface BackupsData {
  folder: string;
  schedule: Schedule;
  nextRun: number | null;
  /** The last scheduled archive that failed, until one succeeds. */
  lastFailure?: { at: number; message: string } | null;
  archives: ArchiveInfo[];
}

export const useBackups = (enabled: boolean) =>
  useQuery({ queryKey: ['admin-archives'], queryFn: () => api<BackupsData>('/api/admin/archives'), enabled });

/** "1.2 GB", "340 MB", "12 kB" in the reader's own number format. */
const size = (b: number) => {
  const [n, unit] =
    b > 1e9 ? [b / 1e9, 'gigabyte'] : b > 1e6 ? [b / 1e6, 'megabyte'] : [Math.ceil(b / 1e3), 'kilobyte'];
  return new Intl.NumberFormat(undefined, { style: 'unit', unit, maximumFractionDigits: 1 }).format(n);
};
const kind = (name: string) =>
  name.startsWith('railtally-scheduled-')
    ? i18n.t('settings:backups.kindScheduled')
    : name.startsWith('railtally-before-restore-')
      ? i18n.t('settings:backups.kindBeforeRestore')
      : i18n.t('settings:backups.kindManual');

export function BackupsSection({
  data,
  schedule,
  onSchedule,
}: {
  data: BackupsData;
  schedule: Schedule;
  onSchedule: (s: Schedule) => void;
}) {
  const { t } = useTranslation(['settings', 'common']);
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ name: string; file?: File } | null>(null);

  const archiveNow = async () => {
    setBusy('archive');
    try {
      const a = await api<ArchiveInfo>('/api/admin/archives', { method: 'POST', timeoutMs: null });
      await queryClient.invalidateQueries({ queryKey: ['admin-archives'] });
      notifications.show({ message: t('backups.written', { name: a.name, size: size(a.sizeBytes) }) });
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('backups.archiveFailed') });
    } finally {
      setBusy(null);
      // An archive sets aside a file damaged on disk, which then shows as missing: the panel
      // with the ways to repair it appears without reloading.
      void queryClient.invalidateQueries({ queryKey: ['admin-missing-files'] });
    }
  };

  const restore = async (target: { name: string; file?: File }) => {
    setBusy('restore');
    try {
      if (target.file) {
        const res = await fetch('/api/admin/restore', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/zip' },
          body: target.file,
        });
        const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        if (!res.ok) {
          throw new Error(typeof data.error === 'string' ? errorMessage(data.error, data) : t('backups.restoreFailed'));
        }
      } else {
        await api(`/api/admin/archives/${target.name}/restore`, { method: 'POST', timeoutMs: null });
      }
      notifications.show({ message: t('backups.restored') });
      // Everything changed, possibly including who is signed in: start fresh.
      setTimeout(() => window.location.assign('/'), 800);
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof Error ? err.message : t('backups.restoreFailed') });
      setBusy(null);
    }
  };

  return (
    <Paper withBorder p="md" radius="md">
      <Stack gap="sm">
        <div>
          <Title order={4}>{t('backups.title')}</Title>
          <Text size="sm" c="dimmed">
            {t('backups.intro')}
          </Text>
        </div>

        {data.lastFailure && (
          <Alert color="red" role="alert" title={t('backups.failedTitle')}>
            {t(data.schedule.mode === 'off' ? 'backups.failedTextOff' : 'backups.failedText', {
              when: new Date(data.lastFailure.at).toLocaleString(),
              message: data.lastFailure.message,
            })}
          </Alert>
        )}

        <MissingFilesPanel />

        <Group grow align="flex-start">
          <Select
            label={t('backups.automatic')}
            data={[
              { value: 'off', label: t('backups.off') },
              { value: 'daily', label: t('backups.daily') },
              { value: 'weekly', label: t('backups.weekly') },
              { value: 'monthly', label: t('backups.monthly') },
              { value: 'custom', label: t('backups.custom') },
            ]}
            value={schedule.mode}
            onChange={(v) => v && onSchedule({ ...schedule, mode: v as Schedule['mode'] })}
            allowDeselect={false}
          />
          {schedule.mode === 'custom' && (
            <NumberInput
              label={t('backups.everyDays')}
              min={1}
              max={365}
              value={schedule.everyDays}
              onChange={(v) => onSchedule({ ...schedule, everyDays: Math.max(1, Number(v) || 1) })}
            />
          )}
          <TextInput
            label={t('backups.at')}
            placeholder="03:00"
            value={schedule.time}
            disabled={schedule.mode === 'off'}
            onChange={(e) => onSchedule({ ...schedule, time: e.currentTarget.value })}
            error={/^([01]\d|2[0-3]):[0-5]\d$/.test(schedule.time) ? null : t('backups.useHHMM')}
          />
          <NumberInput
            label={t('backups.keepNewest')}
            min={1}
            max={365}
            value={schedule.keep}
            disabled={schedule.mode === 'off'}
            onChange={(v) => onSchedule({ ...schedule, keep: Math.max(1, Number(v) || 1) })}
          />
        </Group>
        <TextInput
          label={t('backups.folder')}
          description={t('backups.folderHint')}
          placeholder={data.folder}
          value={schedule.folder ?? ''}
          onChange={(e) => onSchedule({ ...schedule, folder: e.currentTarget.value.trim() || null })}
        />
        {(() => {
          // Whether a backup exists at all, and how old the newest is, at a glance.
          const newest = data.archives.reduce<ArchiveInfo | null>(
            (best, a) => (!best || a.createdAt > best.createdAt ? a : best),
            null,
          );
          return (
            <Text size="xs" c={newest ? 'dimmed' : 'orange'}>
              {newest
                ? t('backups.last', { when: new Date(newest.createdAt).toLocaleString(), kind: kind(newest.name) })
                : t('backups.none')}
            </Text>
          );
        })()}
        {data.nextRun && schedule.mode !== 'off' && (
          <Text size="xs" c="dimmed">
            {t('backups.next', {
              when: data.nextRun <= Date.now() ? t('backups.soon') : new Date(data.nextRun).toLocaleString(),
            })}
          </Text>
        )}

        <Group>
          <Button
            leftSection={<IconArchive size={16} />}
            variant="default"
            onClick={archiveNow}
            loading={busy === 'archive'}
          >
            {t('backups.archiveNow')}
          </Button>
          <FileButton onChange={(f) => f && setConfirm({ name: f.name, file: f })} accept=".zip,application/zip">
            {(props) => (
              <Button {...props} leftSection={<IconUpload size={16} />} variant="subtle" color="red">
                {t('backups.restoreFile')}
              </Button>
            )}
          </FileButton>
        </Group>

        {data.archives.length > 0 && (
          <Table>
            <Table.Tbody>
              {data.archives.map((a) => (
                <Table.Tr key={a.name}>
                  <Table.Td>
                    <Text size="sm">{new Date(a.createdAt).toLocaleString()}</Text>
                    <Text size="xs" c="dimmed">
                      {kind(a.name)} · {size(a.sizeBytes)}
                    </Text>
                  </Table.Td>
                  <Table.Td w={200}>
                    <Group gap="xs" justify="flex-end">
                      <Anchor href={`/api/admin/archives/${a.name}`} size="sm" download>
                        {t('backups.download')}
                      </Anchor>
                      <Button size="xs" variant="subtle" color="red" onClick={() => setConfirm({ name: a.name })}>
                        {t('backups.restore')}
                      </Button>
                    </Group>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        )}
      </Stack>

      {confirm && (
        <Modal opened onClose={() => setConfirm(null)} title={t('backups.confirmTitle')}>
          <Stack>
            <Alert color="red">{t('backups.confirmWarning', { name: confirm.name })}</Alert>
            <Text size="sm">{t('backups.confirmBody')}</Text>
            <Group justify="flex-end">
              <Button variant="default" onClick={() => setConfirm(null)}>
                {t('common:cancel')}
              </Button>
              <Button color="red" loading={busy === 'restore'} onClick={() => restore(confirm)}>
                {t('backups.replace')}
              </Button>
            </Group>
          </Stack>
        </Modal>
      )}
    </Paper>
  );
}
