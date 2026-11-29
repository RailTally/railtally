// Import page card: send changes back to JMRI DecoderPro (roadmap 4.5, maintainer picks
// 2026-11-29). Upload a zip of the JMRI roster folder; RailTally shows what it would change
// (lettering + a RailTally ID on linked locos) and which of your locos JMRI doesn't have, then
// downloads a zip of updated copies to copy into JMRI with JMRI closed. RailTally never writes
// into JMRI itself, and CVs are never touched.

import { Alert, Button, Checkbox, FileButton, Group, List, Modal, Paper, Stack, Text, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useState } from 'react';
import { ApiError, api, apiUpload, inCollection } from '../lib/api.ts';

interface Plan {
  updates: {
    rosterId: string;
    itemLabel: string;
    changes: { label: string; before: string | null; after: string }[];
  }[];
  unchanged: number;
  newLocos: { itemId: string; label: string; rosterId: string; suggested: boolean; wasLinked: boolean }[];
}

export function JmriRosterExport({ collectionId }: { collectionId: string }) {
  const [busy, setBusy] = useState(false);
  const [fileId, setFileId] = useState<string | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [include, setInclude] = useState<Set<string>>(new Set());

  const fail = (err: unknown) =>
    notifications.show({
      color: 'red',
      message: err instanceof ApiError || err instanceof Error ? err.message : 'Could not reach RailTally.',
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
        throw new Error(data.message ?? 'Could not make the file.');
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
        message:
          'Zip saved. Close JMRI, back up its roster folder, then copy the files in (READ-ME-FIRST.txt has the steps).',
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
    <Paper withBorder p="md" radius="md">
      <Group justify="space-between" wrap="nowrap">
        <div>
          <Title order={5}>Send changes to JMRI</Title>
          <Text size="sm" c="dimmed">
            Zip your JMRI roster folder and choose the zip. You get back updated copies (road names, numbers, makers and
            a RailTally ID; new locos too) to copy into JMRI. CVs and DCC settings stay as they are.
          </Text>
        </div>
        <FileButton onChange={upload} accept=".zip,application/zip">
          {(props) => (
            <Button variant="light" loading={busy && !plan} style={{ flexShrink: 0 }} {...props}>
              Choose zip
            </Button>
          )}
        </FileButton>
      </Group>

      <Modal opened={!!plan} onClose={close} size="lg" title="Send changes to JMRI">
        {plan && (
          <Stack gap="sm">
            <Text size="sm" fw={500}>
              {plan.updates.length
                ? `${plan.updates.length} loco${plan.updates.length === 1 ? '' : 's'} in JMRI will change`
                : 'No changes to locos already in JMRI'}
              {plan.unchanged ? ` (${plan.unchanged} already match)` : ''}
            </Text>
            {plan.updates.map((u) => (
              <div key={u.rosterId}>
                <Text size="sm">
                  {u.rosterId} · {u.itemLabel}
                </Text>
                <List size="xs" c="dimmed" withPadding>
                  {u.changes.map((c) => (
                    <List.Item key={c.label}>
                      {c.label}: {c.label === 'RailTally ID' ? 'added' : `${c.before ?? '—'} → ${c.after}`}
                    </List.Item>
                  ))}
                </List>
              </div>
            ))}
            {plan.newLocos.length > 0 && (
              <>
                <Text size="sm" fw={500} mt="xs">
                  Your locos JMRI doesn't have
                </Text>
                <Text size="xs" c="dimmed">
                  Ticked ones are added as new roster entries (no CVs yet: read them from the decoder in DecoderPro).
                  Locos with DCC are ticked to start with.
                </Text>
                {plan.newLocos.map((n) => (
                  <Checkbox
                    key={n.itemId}
                    checked={include.has(n.itemId)}
                    onChange={(e) => toggle(n.itemId, e.currentTarget.checked)}
                    label={`${n.label} → ${n.rosterId}${n.wasLinked ? ' (exported before, not in JMRI yet)' : ''}`}
                  />
                ))}
              </>
            )}
            <Alert variant="light" color="blue">
              RailTally doesn't touch JMRI. You copy the files in yourself, with JMRI closed and its roster folder
              backed up first.
            </Alert>
            <Group justify="flex-end">
              <Button variant="default" onClick={close}>
                Cancel
              </Button>
              <Button onClick={download} loading={busy} disabled={!plan.updates.length && include.size === 0}>
                Download zip
              </Button>
            </Group>
          </Stack>
        )}
      </Modal>
    </Paper>
  );
}
