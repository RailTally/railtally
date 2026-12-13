// Import page card: JMRI OperationsPro cars and engines (roadmap 4.3, maintainer picks
// 2026-11-30). Upload a zip of the operations folder (or one Ops file), see each car and engine
// as linked / matched / needs your choice / new, adjust, import. Matched items only get the
// fields that are empty in RailTally; new ones are added only when picked. Undo is in Past
// imports, like any import.

import { Alert, Badge, Button, Group, Modal, Paper, Select, Stack, Text, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import i18n, { labelMap } from '../i18n/index.ts';
import { ApiError, api, apiUpload, inCollection, LONG_TIMEOUT_MS } from '../lib/api.ts';
import { useReferenceList } from '../lib/queries.ts';
import { uuidv7 } from '../lib/uuid.ts';
import { FileButton } from './FileButton.tsx';

type Choice = 'skip' | 'new' | { itemId: string };

interface Row {
  key: string;
  kind: 'car' | 'engine';
  entryId: string;
  label: string;
  match:
    | { kind: 'linked' | 'matched'; itemId: string }
    | { kind: 'ambiguous'; candidates: string[]; reason: string }
    | { kind: 'new' };
  action: 'update' | 'create' | 'skip';
  item: { id: string; label: string } | null;
  candidates: { id: string; label: string }[];
  changes: { field: string; label: string; after: string }[];
  creates: {
    name: string;
    roadName: { name: string; isNew: boolean } | null;
    carType: { name: string; isNew: boolean } | null;
  } | null;
  warnings: string[];
}

interface Plan {
  rows: Row[];
  counts: {
    cars: number;
    engines: number;
    update: number;
    create: number;
    skip: number;
    ambiguous: number;
    changes: number;
    new: number;
  };
  needsScale: boolean;
  suggestedScaleId: string | null;
}

interface Uploaded {
  fileId: string;
  filename: string;
  cars: number;
  engines: number;
  jmriVersion: string | null;
}

const REASON = labelMap('jmri:ops.reason', [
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
      label: i18n.t('jmri:ops.update', { name: r.item?.label ?? i18n.t('jmri:ops.thisItem') }),
    });
  }
  for (const c of r.candidates)
    opts.push({ value: `item:${c.id}`, label: i18n.t('jmri:ops.update', { name: c.label }) });
  // A linked entry is that item: adding it again as new isn't offered (core refuses it).
  if (r.match.kind !== 'linked') {
    opts.push({ value: 'new', label: r.kind === 'car' ? i18n.t('jmri:ops.addCar') : i18n.t('jmri:ops.addEngine') });
  }
  opts.push({ value: 'skip', label: i18n.t('jmri:ops.skip') });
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
      {t('ops.notInRailTally')}
    </Badge>
  );
}

export function JmriOpsImport({ collectionId }: { collectionId: string }) {
  const { t } = useTranslation(['jmri', 'common']);
  const queryClient = useQueryClient();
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
    const p = await api<Plan>(inCollection(collectionId, '/jmri/ops/plan'), {
      method: 'POST',
      body: { fileId, choices: next },
    });
    setPlan(p);
    setRequestId(uuidv7());
    return p;
  };

  const upload = async (f: File | null) => {
    if (!f) return;
    setBusy(true);
    try {
      const form = new FormData();
      form.set('file', f);
      const up = await apiUpload<Uploaded>(inCollection(collectionId, '/jmri/ops/files'), form);
      setChoices({});
      const p = await replan(up.fileId, {});
      setScaleId(p.suggestedScaleId);
      setFile(up);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  const choose = async (key: string, value: string | null) => {
    if (!file || !value) return;
    const choice: Choice = value === 'skip' || value === 'new' ? value : { itemId: value.slice(5) };
    const next = { ...choices, [key]: choice };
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
      const r = await api<{ plan: Plan }>(inCollection(collectionId, '/jmri/ops'), {
        method: 'POST',
        body: { fileId: file.fileId, choices, scaleId: plan.needsScale ? scaleId : null, requestId },
        timeoutMs: LONG_TIMEOUT_MS,
      });
      await queryClient.invalidateQueries({ queryKey: [collectionId] });
      notifications.show({
        color: 'green',
        message: t('ops.imported', { updated: r.plan.counts.update, added: r.plan.counts.create }),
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
    <Paper withBorder p="md" radius="md" h="100%">
      <Stack gap="xs" h="100%">
        <Title order={5}>{t('card.from')}</Title>
        <Text size="sm" c="dimmed" style={{ flexGrow: 1 }}>
          {t('ops.intro')}
        </Text>
        <FileButton onChange={upload} accept=".zip,.xml,application/zip,text/xml,application/xml">
          {(props) => (
            <Button variant="light" loading={busy && !file} style={{ alignSelf: 'flex-start' }} {...props}>
              {t('ops.choose')}
            </Button>
          )}
        </FileButton>
      </Stack>

      <Modal opened={!!file && !!plan} onClose={close} size="xl" title={t('ops.modalTitle')}>
        {file && plan && counts && (
          <Stack gap="sm">
            <Text size="sm" c="dimmed">
              {t('ops.fileInfo', { file: file.filename, cars: counts.cars, engines: counts.engines })}
              {file.jmriVersion ? t('import.writtenBy', { version: file.jmriVersion.split('+')[0] }) : ''}
              {t('import.nothingYet')}
            </Text>
            <Text size="sm">{t('ops.fillBlanks')}</Text>
            {counts.ambiguous > 0 && (
              <Alert color="orange" variant="light">
                {t('ops.ambiguous', { count: counts.ambiguous })}
              </Alert>
            )}
            {counts.new > 0 && (
              <Text size="sm" c="dimmed">
                {t('ops.newHint', { count: counts.new })}
              </Text>
            )}
            {plan.needsScale && (
              <Select
                label={t('ops.scale')}
                description={t('ops.scaleHint')}
                data={(scales.data ?? []).map((s) => ({ value: s.id, label: s.name }))}
                value={scaleId}
                onChange={setScaleId}
                searchable
                maw={320}
              />
            )}
            {plan.rows.map((r) => (
              <Paper key={r.key} withBorder p="sm" radius="sm">
                <Group justify="space-between" align="flex-start" gap="sm">
                  <div style={{ flex: 1, minWidth: 220 }}>
                    <Group gap="xs">
                      <Text size="sm" fw={500}>
                        {r.label}
                      </Text>
                      <Badge variant="outline" color="gray" size="sm">
                        {r.kind === 'car' ? t('ops.car') : t('ops.engine')}
                      </Badge>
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
                          <Text key={c.field} size="xs" c="dimmed">
                            {t('ops.fill', { label: c.label, after: c.after })}
                          </Text>
                        ))
                      ) : (
                        <Text size="xs" c="dimmed">
                          {t('ops.nothingEmpty')}
                        </Text>
                      ))}
                    {r.action === 'create' && r.creates && (
                      <Text size="xs" c="dimmed">
                        {t('ops.newItem', {
                          details: [
                            r.creates.name,
                            r.creates.roadName &&
                              (r.creates.roadName.isNew
                                ? t('import.newRoad', { name: r.creates.roadName.name })
                                : r.creates.roadName.name),
                            r.creates.carType?.isNew ? t('ops.newCarType', { name: r.creates.carType.name }) : null,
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
                    onChange={(v) => choose(r.key, v)}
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
