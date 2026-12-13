// Import page card: a JMRI DecoderPro roster (roadmap 4.2, maintainer picks 2026-11-29).
// Upload roster.xml, see each loco as linked / matched / needs your choice / new, adjust,
// import. Matched locos get their DCC details from JMRI; new ones are added as owned items in
// the scale picked here. CVs are never read. Undo is in Past imports, like any import.

import { Alert, Badge, Button, Group, Modal, Paper, Select, Stack, Text, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import i18n, { labelMap } from '../i18n/index.ts';
import { ApiError, api, apiUpload, inCollection, LONG_TIMEOUT_MS } from '../lib/api.ts';
import { useReferenceList, useSettings } from '../lib/queries.ts';
import { uuidv7 } from '../lib/uuid.ts';
import { FileButton } from './FileButton.tsx';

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

const REASON = labelMap('jmri:import.reason', [
  'several_items',
  'road_differs',
  'road_unknown',
  'claimed_twice',
  'linked_elsewhere',
]) as Record<string, string>;

const choiceValue = (r: Row) =>
  r.action === 'update' && r.item ? `item:${r.item.id}` : r.action === 'create' ? 'new' : 'skip';

function optionsFor(r: Row) {
  const opts: { value: string; label: string }[] = [];
  if (r.match.kind === 'linked' || r.match.kind === 'matched') {
    opts.push({
      value: `item:${r.match.itemId}`,
      label: i18n.t('jmri:import.update', { name: r.item?.label ?? i18n.t('jmri:import.thisLoco') }),
    });
  }
  for (const c of r.candidates)
    opts.push({ value: `item:${c.id}`, label: i18n.t('jmri:import.update', { name: c.label }) });
  // A linked entry is that loco: adding it again as new isn't offered (core refuses it).
  if (r.match.kind !== 'linked') opts.push({ value: 'new', label: i18n.t('jmri:import.addNew') });
  opts.push({ value: 'skip', label: i18n.t('jmri:import.skip') });
  return opts;
}

function StatusBadge({ row }: { row: Row }) {
  const { t } = useTranslation('jmri');
  const k = row.match.kind;
  if (k === 'linked') return <Badge variant="light">{t('import.linked')}</Badge>;
  if (k === 'matched') return <Badge variant="light">{t('import.matched')}</Badge>;
  if (k === 'ambiguous')
    return (
      <Badge variant="light" color="orange">
        {t('import.needsChoice')}
      </Badge>
    );
  return (
    <Badge variant="light" color="gray">
      {t('import.new')}
    </Badge>
  );
}

export function JmriRosterImport({ collectionId }: { collectionId: string }) {
  const { t } = useTranslation(['jmri', 'common']);
  const queryClient = useQueryClient();
  const settings = useSettings(collectionId);
  const scales = useReferenceList(collectionId, 'scale');
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState<Uploaded | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [scaleId, setScaleId] = useState<string | null>(null);
  /** One per preview: an import sent again (a lost reply, a double click) isn't applied twice. */
  const [requestId, setRequestId] = useState<string>(() => uuidv7());

  const fail = (err: unknown) =>
    notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('common:unreachable') });

  const replan = async (fileId: string, next: Record<string, Choice>) => {
    const p = await api<Plan>(inCollection(collectionId, '/jmri/roster/plan'), {
      method: 'POST',
      body: { fileId, choices: next },
    });
    setPlan(p);
    setRequestId(uuidv7());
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
        body: { fileId: file.fileId, choices, scaleId: plan.needsScale ? scaleId : null, requestId },
        timeoutMs: LONG_TIMEOUT_MS,
      });
      await queryClient.invalidateQueries({ queryKey: [collectionId] });
      const { update, create } = r.plan.counts;
      notifications.show({
        color: 'green',
        message: t('import.imported', { updated: t('import.locos', { count: update }), added: create }),
      });
      close();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  const counts = plan?.counts;
  const replaced = (plan?.rows ?? [])
    .filter((r) => r.action === 'update')
    .reduce((n, r) => n + r.changes.filter((c) => c.before !== null && c.before !== '').length, 0);
  return (
    <Paper withBorder p="md" radius="md" h="100%">
      <Stack gap="xs" h="100%">
        <Title order={5}>{t('card.from')}</Title>
        <Text size="sm" c="dimmed" style={{ flexGrow: 1 }}>
          {t('import.intro')}
        </Text>
        <FileButton onChange={upload} accept=".xml,text/xml,application/xml">
          {(props) => (
            <Button variant="light" loading={busy && !file} style={{ alignSelf: 'flex-start' }} {...props}>
              {t('import.choose')}
            </Button>
          )}
        </FileButton>
      </Stack>

      <Modal opened={!!file && !!plan} onClose={close} size="xl" title={t('import.modalTitle')}>
        {file && plan && counts && (
          <Stack gap="sm">
            <Text size="sm" c="dimmed">
              {t('import.fileInfo', { file: file.filename, locos: t('import.locos', { count: file.count }) })}
              {file.jmriVersion ? t('import.writtenBy', { version: file.jmriVersion.split('+')[0] }) : ''}
              {t('import.nothingYet')}
            </Text>
            {counts.ambiguous > 0 && (
              <Alert color="orange" variant="light">
                {t('import.ambiguous', { count: counts.ambiguous })}
              </Alert>
            )}
            {replaced > 0 && (
              // JMRI is in charge of DCC fields (data-model §13), so a value already filled in is
              // replaced: said plainly before you import (Codex adversarial review 2026-12-09).
              <Alert color="yellow" variant="light">
                {t('import.replaces', { count: replaced })}
              </Alert>
            )}
            {plan.needsScale && (
              <Select
                label={t('import.scale')}
                description={t('import.scaleHint')}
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
                        {REASON[r.match.reason] ?? t('import.moreThanOne')}
                      </Text>
                    )}
                    {r.action === 'update' &&
                      (r.changes.length ? (
                        r.changes.map((c) => (
                          <Text key={c.label} size="xs" c="dimmed">
                            {t('import.change', { label: c.label, before: c.before ?? '—', after: c.after })}
                          </Text>
                        ))
                      ) : (
                        <Text size="xs" c="dimmed">
                          {t('import.upToDate')}
                        </Text>
                      ))}
                    {r.action === 'create' && r.creates && (
                      <Text size="xs" c="dimmed">
                        {t('import.newLoco', {
                          details: [
                            r.creates.manufacturer &&
                              (r.creates.manufacturer.isNew
                                ? t('import.newMaker', { name: r.creates.manufacturer.name })
                                : r.creates.manufacturer.name),
                            r.creates.product,
                            r.creates.roadName &&
                              (r.creates.roadName.isNew
                                ? t('import.newRoad', { name: r.creates.roadName.name })
                                : r.creates.roadName.name),
                            r.creates.decoder,
                          ]
                            .filter(Boolean)
                            .join(' · '),
                        })}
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
                    aria-label={t('import.whatToDo', { name: r.label })}
                  />
                </Group>
              </Paper>
            ))}
            <Group justify="space-between">
              <Text size="sm">
                {t('import.totals', { update: counts.update, create: counts.create, skip: counts.skip })}
              </Text>
              <Group gap="xs">
                <Button variant="default" onClick={close}>
                  {t('import.cancel')}
                </Button>
                <Button
                  onClick={apply}
                  loading={busy}
                  disabled={counts.update + counts.create === 0 || (plan.needsScale && !scaleId)}
                >
                  {t('import.import')}
                </Button>
              </Group>
            </Group>
          </Stack>
        )}
      </Modal>
    </Paper>
  );
}
