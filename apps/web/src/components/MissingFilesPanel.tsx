// Missing files (2026-12-09), on Settings → Backups for the administrator: photos and receipts
// the database lists but the attachments folder lacks. Shown only when there are some, with
// ways to get them back (from an archive, or a file you still have) or let them go, and to
// archive without them meanwhile.

import { Alert, Button, Group, Modal, Stack, Table, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconAlertTriangle } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, errorMessage } from '../lib/api.ts';
import { FileButton } from './FileButton.tsx';

export interface MissingFile {
  attachmentId: string;
  collectionName: string;
  sha256: string;
  originalFilename: string | null;
  createdAt: number;
  inTrash: boolean;
  uses: { target: 'item' | 'order' | 'modification' | 'product' | 'valuation'; label: string | null }[];
}

/** POSTs a body other than JSON (a zip, a form) and returns the JSON answer, or throws its message. */
async function send<T>(path: string, body: BodyInit, type?: string): Promise<T> {
  const res = await fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    ...(type ? { headers: { 'content-type': type } } : {}),
    body,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(errorMessage(typeof data.error === 'string' ? data.error : `http_${res.status}`, data));
  return data as T;
}

export function MissingFilesPanel() {
  const { t } = useTranslation(['settings', 'common']);
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: ['admin-missing-files'],
    queryFn: () => api<{ files: MissingFile[] }>('/api/admin/missing-files'),
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [forget, setForget] = useState<MissingFile[] | null>(null);
  const files = data?.files ?? [];
  if (files.length === 0) return null;

  const run = async (key: string, action: () => Promise<string>) => {
    setBusy(key);
    try {
      notifications.show({ message: await action() });
      await queryClient.invalidateQueries({ queryKey: ['admin-missing-files'] });
      await queryClient.invalidateQueries({ queryKey: ['admin-archives'] });
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof Error ? err.message : t('missing.failed') });
    } finally {
      setBusy(null);
    }
  };
  type Recovered = { recovered: number; stillMissing: number };
  const recovered = (r: Recovered) => t('missing.recovered', { count: r.recovered, left: r.stillMissing });

  const describeUse = (u: MissingFile['uses'][number]) =>
    u.label ? t(`missing.use.${u.target}`, { label: u.label }) : t(`missing.useUnnamed.${u.target}`);

  return (
    <Alert color="yellow" icon={<IconAlertTriangle size={18} />} title={t('missing.title', { count: files.length })}>
      <Stack gap="sm">
        <Text size="sm">{t('missing.intro')}</Text>
        <Group gap="xs">
          <Button
            size="xs"
            loading={busy === 'archives'}
            onClick={() =>
              run('archives', async () =>
                recovered(
                  await api<Recovered>('/api/admin/missing-files/recover', { method: 'POST', timeoutMs: null }),
                ),
              )
            }
          >
            {t('missing.lookInArchives')}
          </Button>
          <FileButton
            accept=".zip,application/zip"
            onChange={(f) =>
              f &&
              run('upload', async () =>
                recovered(await send<Recovered>('/api/admin/missing-files/recover-upload', f, 'application/zip')),
              )
            }
          >
            {(props) => (
              <Button {...props} size="xs" variant="default" loading={busy === 'upload'}>
                {t('missing.lookInFile')}
              </Button>
            )}
          </FileButton>
          <Button
            size="xs"
            variant="default"
            loading={busy === 'archive'}
            onClick={() =>
              run('archive', async () => {
                const a = await api<{ name: string }>('/api/admin/archives', {
                  method: 'POST',
                  body: { withoutMissing: true },
                  timeoutMs: null,
                });
                return t('missing.archived', { name: a.name, count: files.length });
              })
            }
          >
            {t('missing.archiveWithout')}
          </Button>
          <Button size="xs" variant="subtle" color="red" onClick={() => setForget(files)}>
            {t('missing.forgetAll')}
          </Button>
        </Group>

        <Table>
          <Table.Tbody>
            {files.map((f) => (
              <Table.Tr key={f.attachmentId}>
                <Table.Td>
                  <Text size="sm">{f.originalFilename ?? f.sha256.slice(0, 12)}</Text>
                  <Text size="xs" c="dimmed">
                    {[
                      f.collectionName,
                      f.uses.length ? f.uses.map(describeUse).join(', ') : t('missing.unused'),
                      t('missing.added', { date: new Date(f.createdAt).toLocaleDateString() }),
                      ...(f.inTrash ? [t('missing.inTrash')] : []),
                    ].join(' · ')}
                  </Text>
                </Table.Td>
                <Table.Td w={220}>
                  <Group gap="xs" justify="flex-end" wrap="nowrap">
                    <FileButton
                      accept="image/*,application/pdf"
                      onChange={(file) => {
                        if (!file) return;
                        const form = new FormData();
                        form.set('file', file);
                        void run(f.attachmentId, async () => {
                          const r = await send<{ exact: boolean }>(
                            `/api/admin/missing-files/${f.attachmentId}/replace`,
                            form,
                          );
                          return r.exact ? t('missing.putBack') : t('missing.replaced');
                        });
                      }}
                    >
                      {(props) => (
                        <Button {...props} size="xs" variant="subtle" loading={busy === f.attachmentId}>
                          {t('missing.replace')}
                        </Button>
                      )}
                    </FileButton>
                    <Button size="xs" variant="subtle" color="red" onClick={() => setForget([f])}>
                      {t('missing.forget')}
                    </Button>
                  </Group>
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Stack>

      {forget && (
        <Modal opened onClose={() => setForget(null)} title={t('missing.forgetTitle', { count: forget.length })}>
          <Stack>
            <Text size="sm">{t('missing.forgetBody', { count: forget.length })}</Text>
            <Group justify="flex-end">
              <Button variant="default" onClick={() => setForget(null)}>
                {t('common:cancel')}
              </Button>
              <Button
                color="red"
                loading={busy === 'forget'}
                onClick={() =>
                  run('forget', async () => {
                    const r = await api<{ forgotten: number }>('/api/admin/missing-files/forget', {
                      method: 'POST',
                      body: { ids: forget.map((f) => f.attachmentId) },
                    });
                    setForget(null);
                    return t('missing.forgotten', { count: r.forgotten });
                  })
                }
              >
                {t('missing.forgetConfirm', { count: forget.length })}
              </Button>
            </Group>
          </Stack>
        </Modal>
      )}
    </Alert>
  );
}
