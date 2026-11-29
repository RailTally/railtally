// Import page card: a JMRI DecoderPro roster (roadmap 4.2, maintainer picks 2026-11-29).
// Upload roster.xml, see each loco as linked / matched / needs your choice / new, adjust,
// import. Matched locos get their DCC details from JMRI; new ones are added as owned items in
// the scale picked here. CVs are never read. Undo is in Past imports, like any import.

import { Alert, Badge, Button, FileButton, Group, Modal, Paper, Select, Stack, Text, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiError, api, apiUpload, inCollection } from '../lib/api.ts';
import { useReferenceList, useSettings } from '../lib/queries.ts';

type Choice = 'skip' | 'new' | { itemId: string };

interface Row {
  entryId: string;
  label: string;
  match:
    | { kind: 'linked' | 'matched'; itemId: string }
    | { kind: 'ambiguous'; candidates: string[]; reason: string }
    | { kind: 'new' };
  action: 'update' | 'create' | 'skip';
  item: { id: string; label: string } | null;
  candidates: { id: string; label: string }[];
  changes: { label: string; before: string | null; after: string }[];
  creates: {
    manufacturer: { name: string; isNew: boolean } | null;
    roadName: { name: string; isNew: boolean } | null;
    product: string;
    decoder: string | null;
  } | null;
  warnings: string[];
}

interface Plan {
  rows: Row[];
  counts: { entries: number; update: number; create: number; skip: number; ambiguous: number; changes: number };
  needsScale: boolean;
}

interface Uploaded {
  fileId: string;
  filename: string;
  kind: 'index' | 'locomotive';
  jmriVersion: string | null;
  count: number;
}

const REASON: Record<string, string> = {
  several_items: 'Several of your locos have this road name and number.',
  road_differs: 'A loco with this number has a different road name.',
  road_unknown: "JMRI doesn't give a road name; a loco with this number exists.",
  claimed_twice: 'Another roster entry matches the same loco.',
  linked_elsewhere: 'This loco is linked to a different JMRI entry. Renamed in JMRI? Pick it to move the link.',
};

const choiceValue = (r: Row) =>
  r.action === 'update' && r.item ? `item:${r.item.id}` : r.action === 'create' ? 'new' : 'skip';

function optionsFor(r: Row) {
  const opts: { value: string; label: string }[] = [];
  if (r.match.kind === 'linked' || r.match.kind === 'matched') {
    opts.push({ value: `item:${r.match.itemId}`, label: `Update ${r.item?.label ?? 'this loco'}` });
  }
  for (const c of r.candidates) opts.push({ value: `item:${c.id}`, label: `Update ${c.label}` });
  opts.push({ value: 'new', label: 'Add as a new loco' });
  opts.push({ value: 'skip', label: 'Skip' });
  return opts;
}

function StatusBadge({ row }: { row: Row }) {
  const k = row.match.kind;
  if (k === 'linked') return <Badge variant="light">Linked</Badge>;
  if (k === 'matched') return <Badge variant="light">Matched</Badge>;
  if (k === 'ambiguous')
    return (
      <Badge variant="light" color="orange">
        Needs your choice
      </Badge>
    );
  return (
    <Badge variant="light" color="gray">
      New
    </Badge>
  );
}

export function JmriRosterImport({ collectionId }: { collectionId: string }) {
  const queryClient = useQueryClient();
  const settings = useSettings(collectionId);
  const scales = useReferenceList(collectionId, 'scale');
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState<Uploaded | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [scaleId, setScaleId] = useState<string | null>(null);

  const fail = (err: unknown) =>
    notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : 'Could not reach RailTally.' });

  const replan = async (fileId: string, next: Record<string, Choice>) => {
    const p = await api<Plan>(inCollection(collectionId, '/jmri/roster/plan'), {
      method: 'POST',
      body: { fileId, choices: next },
    });
    setPlan(p);
  };

  const upload = async (f: File | null) => {
    if (!f) return;
    setBusy(true);
    try {
      const form = new FormData();
      form.set('file', f);
      const up = await apiUpload<Uploaded>(inCollection(collectionId, '/jmri/roster/files'), form);
      setChoices({});
      setScaleId(settings.data?.settings['items.default_scale_id'] ?? null);
      await replan(up.fileId, {});
      setFile(up);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  const choose = async (entryId: string, value: string | null) => {
    if (!file || !value) return;
    const choice: Choice = value === 'skip' || value === 'new' ? value : { itemId: value.slice(5) };
    const next = { ...choices, [entryId]: choice };
    setChoices(next);
    try {
      await replan(file.fileId, next);
    } catch (err) {
      fail(err);
    }
  };

  const close = () => {
    setFile(null);
    setPlan(null);
  };

  const apply = async () => {
    if (!file || !plan) return;
    setBusy(true);
    try {
      const r = await api<{ plan: Plan }>(inCollection(collectionId, '/jmri/roster'), {
        method: 'POST',
        body: { fileId: file.fileId, choices, scaleId: plan.needsScale ? scaleId : null },
      });
      await queryClient.invalidateQueries({ queryKey: [collectionId] });
      const { update, create } = r.plan.counts;
      notifications.show({
        color: 'green',
        message: `Roster imported: ${update} loco${update === 1 ? '' : 's'} updated, ${create} added. Undo it from Past imports if needed.`,
      });
      close();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  const counts = plan?.counts;
  return (
    <Paper withBorder p="md" radius="md">
      <Group justify="space-between" wrap="nowrap">
        <div>
          <Title order={5}>JMRI DecoderPro roster</Title>
          <Text size="sm" c="dimmed">
            Choose roster.xml from the roster folder of your JMRI profile. Locos you already have get their DCC address,
            decoder and function labels from JMRI; the rest can be added. CVs aren't read.
          </Text>
        </div>
        <FileButton onChange={upload} accept=".xml,text/xml,application/xml">
          {(props) => (
            <Button variant="light" loading={busy && !file} style={{ flexShrink: 0 }} {...props}>
              Choose file
            </Button>
          )}
        </FileButton>
      </Group>

      <Modal opened={!!file && !!plan} onClose={close} size="xl" title="Import a JMRI roster">
        {file && plan && counts && (
          <Stack gap="sm">
            <Text size="sm" c="dimmed">
              {file.filename} · {file.count} loco{file.count === 1 ? '' : 's'}
              {file.jmriVersion ? ` · written by JMRI ${file.jmriVersion.split('+')[0]}` : ''}. Nothing changes until
              you import, and the import can be undone.
            </Text>
            {counts.ambiguous > 0 && (
              <Alert color="orange" variant="light">
                {counts.ambiguous} loco{counts.ambiguous === 1 ? ' needs' : 's need'} your choice. They're skipped
                unless you pick one of your locos or add them as new.
              </Alert>
            )}
            {plan.needsScale && (
              <Select
                label="Scale for the new locos"
                description="JMRI doesn't record the scale."
                data={(scales.data ?? []).map((s) => ({ value: s.id, label: s.name }))}
                value={scaleId}
                onChange={setScaleId}
                searchable
                maw={320}
              />
            )}
            {plan.rows.map((r) => (
              <Paper key={r.entryId} withBorder p="sm" radius="sm">
                <Group justify="space-between" align="flex-start" gap="sm">
                  <div style={{ flex: 1, minWidth: 220 }}>
                    <Group gap="xs">
                      <Text size="sm" fw={500}>
                        {r.label}
                      </Text>
                      <StatusBadge row={r} />
                    </Group>
                    {r.match.kind === 'ambiguous' && (
                      <Text size="xs" c="orange">
                        {REASON[r.match.reason] ?? 'More than one loco could be this one.'}
                      </Text>
                    )}
                    {r.action === 'update' &&
                      (r.changes.length ? (
                        r.changes.map((c) => (
                          <Text key={c.label} size="xs" c="dimmed">
                            {c.label}: {c.before ?? '—'} → {c.after}
                          </Text>
                        ))
                      ) : (
                        <Text size="xs" c="dimmed">
                          Already up to date.
                        </Text>
                      ))}
                    {r.action === 'create' && r.creates && (
                      <Text size="xs" c="dimmed">
                        New owned loco:{' '}
                        {[
                          r.creates.manufacturer &&
                            `${r.creates.manufacturer.name}${r.creates.manufacturer.isNew ? ' (new maker)' : ''}`,
                          r.creates.product,
                          r.creates.roadName &&
                            `${r.creates.roadName.name}${r.creates.roadName.isNew ? ' (new road name)' : ''}`,
                          r.creates.decoder,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </Text>
                    )}
                    {r.warnings.map((w) => (
                      <Text key={w} size="xs" c="orange">
                        {w}
                      </Text>
                    ))}
                  </div>
                  <Select
                    size="xs"
                    w={260}
                    data={optionsFor(r)}
                    value={choiceValue(r)}
                    onChange={(v) => choose(r.entryId, v)}
                    allowDeselect={false}
                    aria-label={`What to do with ${r.label}`}
                  />
                </Group>
              </Paper>
            ))}
            <Group justify="space-between">
              <Text size="sm">
                Update {counts.update} · Add {counts.create} · Skip {counts.skip}
              </Text>
              <Group gap="xs">
                <Button variant="default" onClick={close}>
                  Cancel
                </Button>
                <Button
                  onClick={apply}
                  loading={busy}
                  disabled={counts.update + counts.create === 0 || (plan.needsScale && !scaleId)}
                >
                  Import
                </Button>
              </Group>
            </Group>
          </Stack>
        )}
      </Modal>
    </Paper>
  );
}
