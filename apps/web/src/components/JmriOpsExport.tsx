// Import page card: send changes back to JMRI OperationsPro (the Ops part of roadmap 4.5,
// maintainer picks 2026-11-30). Upload a zip of the operations folder; RailTally shows what it
// would change on your cars and engines and which owned cars JMRI doesn't have, then downloads
// a zip of updated copies to copy into JMRI with JMRI closed. RailTally never writes into JMRI.

import { Alert, Button, Checkbox, Group, List, Modal, Paper, Stack, Text, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, api, apiUpload, inCollection } from '../lib/api.ts';
import { FileButton } from './FileButton.tsx';

interface Plan {
  updates: {
    kind: 'car' | 'engine';
    entryId: string;
    itemLabel: string;
    changes: { field: string; label: string; before: string | null; after: string }[];
  }[];
  unchanged: number;
  newCars: NewItem[];
  newEngines: NewItem[];
}

interface NewItem {
  itemId: string;
  label: string;
  jmri: { id: string; roadName: string; roadNumber: string; what: string; length: string } | null;
  reason: string | null;
}

/** One "JMRI doesn't have these" list (cars or locos), with tick boxes and Tick all. */
function MissingList({
  title,
  hint,
  list,
  include,
  setInclude,
}: {
  title: string;
  hint: string;
  list: NewItem[];
  include: Set<string>;
  setInclude: (next: Set<string>) => void;
}) {
  const { t } = useTranslation('jmri');
  if (!list.length) return null;
  const addable = list.filter((n) => n.jmri).map((n) => n.itemId);
  const allOn = addable.length > 0 && addable.every((id) => include.has(id));
  const set = (ids: string[], on: boolean) => {
    const next = new Set(include);
    for (const id of ids) {
      if (on) next.add(id);
      else next.delete(id);
    }
    setInclude(next);
  };
  return (
    <>
      <Group justify="space-between" mt="xs">
        <Text size="sm" fw={500}>
          {title}
        </Text>
        {addable.length > 1 && (
          <Button size="compact-xs" variant="subtle" onClick={() => set(addable, !allOn)}>
            {allOn ? t('opsExport.untickAll') : t('opsExport.tickAll')}
          </Button>
        )}
      </Group>
      <Text size="xs" c="dimmed">
        {hint}
      </Text>
      {list.map((n) =>
        n.jmri ? (
          <Checkbox
            key={n.itemId}
            checked={include.has(n.itemId)}
            onChange={(e) => set([n.itemId], e.currentTarget.checked)}
            label={t('opsExport.newCar', {
              name: n.label,
              car: `${n.jmri.roadName} ${n.jmri.roadNumber} · ${n.jmri.what} · ${n.jmri.length}`,
            })}
          />
        ) : (
          <Text key={n.itemId} size="sm" c="dimmed">
            {t('opsExport.cantAdd', { name: n.label, reason: n.reason ?? '' })}
          </Text>
        ),
      )}
    </>
  );
}

export function JmriOpsExport({ collectionId }: { collectionId: string }) {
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
      const up = await apiUpload<{ fileId: string }>(inCollection(collectionId, '/jmri/ops/export/files'), form);
      const p = await api<Plan>(inCollection(collectionId, '/jmri/ops/export/plan'), {
        method: 'POST',
        body: { fileId: up.fileId },
      });
      setInclude(new Set());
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
      const res = await fetch(inCollection(collectionId, '/jmri/ops/export'), {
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
        /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'railtally-jmri-operations.zip';
      a.click();
      URL.revokeObjectURL(url);
      notifications.show({ color: 'green', autoClose: 10000, message: t('opsExport.saved') });
      close();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Paper withBorder p="md" radius="md" h="100%">
      <Stack gap="xs" h="100%">
        <Title order={5}>{t('card.to')}</Title>
        <Text size="sm" c="dimmed" style={{ flexGrow: 1 }}>
          {t('opsExport.intro')}
        </Text>
        <FileButton onChange={upload} accept=".zip,application/zip">
          {(props) => (
            <Button variant="light" loading={busy && !plan} style={{ alignSelf: 'flex-start' }} {...props}>
              {t('export.choose')}
            </Button>
          )}
        </FileButton>
      </Stack>

      <Modal opened={!!plan} onClose={close} size="lg" title={t('opsExport.title')}>
        {plan && (
          <Stack gap="sm">
            <Text size="sm" fw={500}>
              {plan.updates.length
                ? t('opsExport.willChange', { count: plan.updates.length })
                : t('opsExport.noChanges')}
              {plan.unchanged ? t('export.alreadyMatch', { count: plan.unchanged }) : ''}
            </Text>
            {plan.updates.map((u) => (
              <div key={`${u.kind}:${u.entryId}`}>
                <Text size="sm">
                  {u.entryId} · {u.itemLabel}
                </Text>
                <List size="xs" c="dimmed" withPadding>
                  {u.changes.map((c) => (
                    <List.Item key={c.field}>
                      {t('export.change', { label: c.label, before: c.before ?? '—', after: c.after })}
                    </List.Item>
                  ))}
                </List>
              </div>
            ))}
            <MissingList
              title={t('opsExport.missing')}
              hint={t('opsExport.missingHint')}
              list={plan.newCars}
              include={include}
              setInclude={setInclude}
            />
            <MissingList
              title={t('opsExport.missingLocos')}
              hint={t('opsExport.missingLocosHint')}
              list={plan.newEngines}
              include={include}
              setInclude={setInclude}
            />
            <Alert variant="light" color="blue">
              {t('opsExport.noTouch')}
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
