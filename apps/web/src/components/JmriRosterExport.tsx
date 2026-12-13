// Import page card: send changes back to JMRI DecoderPro (roadmap 4.5, maintainer picks
// 2026-11-29). Upload a zip of the JMRI roster folder; RailTally shows what it would change
// (lettering + a RailTally ID on linked locos) and which of your locos JMRI doesn't have, then
// downloads a zip of updated copies to copy into JMRI with JMRI closed. RailTally never writes
// into JMRI itself, and CVs are never touched.

import { Alert, Button, Checkbox, Group, List, Modal, Paper, Stack, Text, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, api, apiUpload, inCollection } from '../lib/api.ts';
import { FileButton } from './FileButton.tsx';

interface Plan {
  updates: {
    rosterId: string;
    itemLabel: string;
    changes: { field: string; label: string; before: string | null; after: string }[];
  }[];
  unchanged: number;
  newLocos: { itemId: string; label: string; rosterId: string; suggested: boolean; wasLinked: boolean }[];
}

export function JmriRosterExport({ collectionId }: { collectionId: string }) {
  const { t } = useTranslation(['jmri', 'common']);
  const [busy, setBusy] = useState(false);
  const [fileId, setFileId] = useState<string | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [include, setInclude] = useState<Set<string>>(new Set());

  const fail = (err: unknown) =>
    notifications.show({
      color: 'red',
      message: err instanceof ApiError || err instanceof Error ? err.message : t('common:unreachable'),
    });

  const upload = async (f: File | null) => {
    if (!f) return;
    setBusy(true);
    try {
      const form = new FormData();
      form.set('file', f);
      const up = await apiUpload<{ fileId: string }>(inCollection(collectionId, '/jmri/roster/export/files'), form);
      const p = await api<Plan>(inCollection(collectionId, '/jmri/roster/export/plan'), {
        method: 'POST',
        body: { fileId: up.fileId },
      });
      setInclude(new Set(p.newLocos.filter((n) => n.suggested).map((n) => n.itemId)));
      setPlan(p);
      setFileId(up.fileId);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  const close = () => {
    setFileId(null);
    setPlan(null);
  };

  const download = async () => {
    if (!fileId) return;
    setBusy(true);
    try {
      const res = await fetch(inCollection(collectionId, '/jmri/roster/export'), {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ fileId, include: [...include] }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { message?: string };
        throw new Error(data.message ?? t('export.fileFailed'));
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download =
        /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'railtally-jmri-roster.zip';
      a.click();
      URL.revokeObjectURL(url);
      notifications.show({
        color: 'green',
        autoClose: 10000,
        message: t('export.saved'),
      });
      close();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  const toggle = (id: string, on: boolean) =>
    setInclude((s) => {
      const next = new Set(s);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  return (
    <Paper withBorder p="md" radius="md" h="100%">
      <Stack gap="xs" h="100%">
        <Title order={5}>{t('card.to')}</Title>
        <Text size="sm" c="dimmed" style={{ flexGrow: 1 }}>
          {t('export.intro')}
        </Text>
        <FileButton onChange={upload} accept=".zip,application/zip">
          {(props) => (
            <Button variant="light" loading={busy && !plan} style={{ alignSelf: 'flex-start' }} {...props}>
              {t('export.choose')}
            </Button>
          )}
        </FileButton>
      </Stack>

      <Modal opened={!!plan} onClose={close} size="lg" title={t('export.title')}>
        {plan && (
          <Stack gap="sm">
            <Text size="sm" fw={500}>
              {plan.updates.length ? t('export.willChange', { count: plan.updates.length }) : t('export.noChanges')}
              {plan.unchanged ? t('export.alreadyMatch', { count: plan.unchanged }) : ''}
            </Text>
            {plan.updates.map((u) => (
              <div key={u.rosterId}>
                <Text size="sm">
                  {u.rosterId} · {u.itemLabel}
                </Text>
                <List size="xs" c="dimmed" withPadding>
                  {u.changes.map((c) => (
                    <List.Item key={c.label}>
                      {c.field === 'railtally'
                        ? t('export.added', { label: t('export.railtallyId') })
                        : t('export.change', { label: c.label, before: c.before ?? '—', after: c.after })}
                    </List.Item>
                  ))}
                </List>
              </div>
            ))}
            {plan.newLocos.length > 0 && (
              <>
                <Text size="sm" fw={500} mt="xs">
                  {t('export.missing')}
                </Text>
                <Text size="xs" c="dimmed">
                  {t('export.missingHint')}
                </Text>
                {plan.newLocos.map((n) => (
                  <Checkbox
                    key={n.itemId}
                    checked={include.has(n.itemId)}
                    onChange={(e) => toggle(n.itemId, e.currentTarget.checked)}
                    label={
                      t('export.newLoco', { name: n.label, id: n.rosterId }) +
                      (n.wasLinked ? t('export.exportedBefore') : '')
                    }
                  />
                ))}
              </>
            )}
            <Alert variant="light" color="blue">
              {t('export.noTouch')}
            </Alert>
            <Group justify="flex-end">
              <Button variant="default" onClick={close}>
                {t('export.cancel')}
              </Button>
              <Button onClick={download} loading={busy} disabled={!plan.updates.length && include.size === 0}>
                {t('export.download')}
              </Button>
            </Group>
          </Stack>
        )}
      </Modal>
    </Paper>
  );
}
