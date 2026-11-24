// Backups (roadmap 1.31), shown to the administrator in Settings. The schedule is edited as
// part of the page's single Save; "Archive now", downloads and restores act straight away.

import {
  Alert,
  Anchor,
  Button,
  FileButton,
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
import { ApiError, api } from '../lib/api.ts';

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
  archives: ArchiveInfo[];
}

export const useBackups = (enabled: boolean) =>
  useQuery({ queryKey: ['admin-archives'], queryFn: () => api<BackupsData>('/api/admin/archives'), enabled });

const size = (b: number) =>
  b > 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.ceil(b / 1e3)} KB`;
const kind = (name: string) =>
  name.startsWith('railtally-scheduled-')
    ? 'Scheduled'
    : name.startsWith('railtally-before-restore-')
      ? 'Before a restore'
      : 'Made by hand';

export function BackupsSection({
  data,
  schedule,
  onSchedule,
}: {
  data: BackupsData;
  schedule: Schedule;
  onSchedule: (s: Schedule) => void;
}) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ name: string; file?: File } | null>(null);

  const archiveNow = async () => {
    setBusy('archive');
    try {
      const a = await api<ArchiveInfo>('/api/admin/archives', { method: 'POST' });
      await queryClient.invalidateQueries({ queryKey: ['admin-archives'] });
      notifications.show({ message: `Archive written: ${a.name} (${size(a.sizeBytes)})` });
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : 'Archive failed.' });
    } finally {
      setBusy(null);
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
        const data = (await res.json().catch(() => ({}))) as { message?: string };
        if (!res.ok) throw new Error(data.message ?? 'Restore failed.');
      } else {
        await api(`/api/admin/archives/${target.name}/restore`, { method: 'POST' });
      }
      notifications.show({ message: 'Restored. Reloading…' });
      // Everything changed, possibly including who is signed in: start fresh.
      setTimeout(() => window.location.assign('/'), 800);
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof Error ? err.message : 'Restore failed.' });
      setBusy(null);
    }
  };

  return (
    <Paper withBorder p="md" radius="md">
      <Stack gap="sm">
        <div>
          <Title order={4}>Backups</Title>
          <Text size="sm" c="dimmed">
            An archive is one .zip with every collection, account and photo on this install. Use it to move RailTally to
            another machine or to go back after a mistake. Only you (the administrator) see this.
          </Text>
        </div>

        <Group grow align="flex-start">
          <Select
            label="Automatic archives"
            data={[
              { value: 'off', label: 'Off' },
              { value: 'daily', label: 'Every day' },
              { value: 'weekly', label: 'Every week' },
              { value: 'monthly', label: 'Every month' },
              { value: 'custom', label: 'Every … days' },
            ]}
            value={schedule.mode}
            onChange={(v) => v && onSchedule({ ...schedule, mode: v as Schedule['mode'] })}
            allowDeselect={false}
          />
          {schedule.mode === 'custom' && (
            <NumberInput
              label="Every (days)"
              min={1}
              max={365}
              value={schedule.everyDays}
              onChange={(v) => onSchedule({ ...schedule, everyDays: Math.max(1, Number(v) || 1) })}
            />
          )}
          <TextInput
            label="At (24h)"
            placeholder="03:00"
            value={schedule.time}
            disabled={schedule.mode === 'off'}
            onChange={(e) => onSchedule({ ...schedule, time: e.currentTarget.value })}
            error={/^([01]\d|2[0-3]):[0-5]\d$/.test(schedule.time) ? null : 'Use HH:MM'}
          />
          <NumberInput
            label="Keep the newest"
            min={1}
            max={365}
            value={schedule.keep}
            disabled={schedule.mode === 'off'}
            onChange={(v) => onSchedule({ ...schedule, keep: Math.max(1, Number(v) || 1) })}
          />
        </Group>
        <TextInput
          label="Folder"
          description="Where archives are written. Pointing this at a NAS or USB drive keeps a copy off this machine (archives are safe on network shares; the live database is not)."
          placeholder={data.folder}
          value={schedule.folder ?? ''}
          onChange={(e) => onSchedule({ ...schedule, folder: e.currentTarget.value.trim() || null })}
        />
        {data.nextRun && schedule.mode !== 'off' && (
          <Text size="xs" c="dimmed">
            Next automatic archive:{' '}
            {data.nextRun <= Date.now() ? 'within the next few minutes' : new Date(data.nextRun).toLocaleString()}
          </Text>
        )}

        <Group>
          <Button
            leftSection={<IconArchive size={16} />}
            variant="default"
            onClick={archiveNow}
            loading={busy === 'archive'}
          >
            Archive now
          </Button>
          <FileButton onChange={(f) => f && setConfirm({ name: f.name, file: f })} accept=".zip,application/zip">
            {(props) => (
              <Button {...props} leftSection={<IconUpload size={16} />} variant="subtle" color="red">
                Restore from a file…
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
                        Download
                      </Anchor>
                      <Button size="xs" variant="subtle" color="red" onClick={() => setConfirm({ name: a.name })}>
                        Restore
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
        <Modal opened onClose={() => setConfirm(null)} title="Restore this archive?">
          <Stack>
            <Alert color="red">
              Everything on this install (all collections, accounts and photos) is replaced by the archive "
              {confirm.name}".
            </Alert>
            <Text size="sm">
              The current state is archived first, so you can go back by restoring that "Before a restore" archive. You
              may need to sign in again afterwards.
            </Text>
            <Group justify="flex-end">
              <Button variant="default" onClick={() => setConfirm(null)}>
                Cancel
              </Button>
              <Button color="red" loading={busy === 'restore'} onClick={() => restore(confirm)}>
                Replace everything
              </Button>
            </Group>
          </Stack>
        </Modal>
      )}
    </Paper>
  );
}
