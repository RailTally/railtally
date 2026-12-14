// Spreadsheet import (roadmap 1.27–1.28): upload → pick the table → say what each column
// is → preview (with the list entries it would add, each swappable for an existing one) →
// import. Every import can be undone in one click from the history below.

import {
  Alert,
  Badge,
  Button,
  Group,
  Modal,
  NumberInput,
  Paper,
  ScrollArea,
  SegmentedControl,
  Select,
  SimpleGrid,
  Stack,
  Stepper,
  Table,
  Tabs,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { type CellValue, headerFingerprint, IMPORT_FIELDS, type ImportField, suggestFields } from '@railtally/shared';
import { IconFileSpreadsheet, IconFileZip, IconTrain, IconUpload } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useParams, useSearchParams } from 'react-router';
import { FileButton } from '../components/FileButton.tsx';
import { type ListValue, ListValues } from '../components/ImportListValues.tsx';
import { ImportPreviewRows, type PreviewRow } from '../components/ImportPreviewRows.tsx';
import { ImportUpdatePreview, type UpdatePlan } from '../components/ImportUpdatePreview.tsx';
import { JmriOpsExport } from '../components/JmriOpsExport.tsx';
import { JmriOpsImport } from '../components/JmriOpsImport.tsx';
import { JmriRosterExport } from '../components/JmriRosterExport.tsx';
import { JmriRosterImport } from '../components/JmriRosterImport.tsx';
import { Loading } from '../components/Loading.tsx';
import { RefEntryModal } from '../components/RefEntryModal.tsx';
import i18n, { labelMap, tKey } from '../i18n/index.ts';
import { ApiError, api, apiUpload, inCollection, LONG_TIMEOUT_MS } from '../lib/api.ts';
import { browserDateOrder } from '../lib/dates.ts';
import { categoryOptions, STATUS_LABELS } from '../lib/labels.ts';
import { formatMoney } from '../lib/money.ts';
import { usePageTitle } from '../lib/page-title.ts';
import { type Category, useReferenceList, useSettings } from '../lib/queries.ts';
import { uuidv7 } from '../lib/uuid.ts';
import { LIST_GROUPS } from './ListsPage.tsx';

/** Same mapping, leaving out the name to save it under and the date order (compared apart). */
function sameMapping(a: Mapping & { dateOrder?: string }, b: Mapping & { dateOrder?: string }): boolean {
  const { saveAs: _sa, dateOrder: _da, ...restA } = a;
  const { saveAs: _sb, dateOrder: _db, ...restB } = b;
  return JSON.stringify(restA) === JSON.stringify(restB);
}

interface UploadedFile {
  fileId: string;
  filename: string;
  sheets: { index: number; name: string; rowCount: number; columnCount: number }[];
}

interface Mapping {
  /** create: new items (first import); update: change existing items matched by RailTally ID. */
  mode?: 'create' | 'update';
  headerRow: number;
  firstColumn: string;
  lastColumn: string;
  defaults: { category: Category; status: 'owned' | 'preordered' | 'wishlist' | 'draft'; scaleId?: string | null };
  columns: Record<string, { field: ImportField; values?: Record<string, string | null> }>;
  splitProductLine: boolean;
  /** Sheet rows unticked in the preview (create mode only; never saved with the mapping). */
  skipRows?: number[];
  saveAs?: string | null;
}

interface Plan {
  currency: string;
  counts: { rows: number; skipped: number; items: number; newProducts: number; orders: number; joinedOrders?: number };
  totalCostMinor: number;
  newReferences: { kind: string; name: string; raw: string; field: ImportField }[];
  guessedReferences: { kind: string; raw: string; field: ImportField; id: string; name: string }[];
  /** Each different text in the Category, Status and DCC columns and what it's read as. */
  listValues?: ListValue[];
  rows: PreviewRow[];
  /** The Series columns: places added, cars put in series, existing catalog entries and owned cars joining. */
  series?: { newEntries: number; links: number; linksToExisting: number; ownedJoining: number };
}

interface Batch {
  id: string;
  status: string;
  sourceFilename: string | null;
  createdAt: number;
  summary: {
    sheet?: string;
    items?: number;
    totalCostMinor?: number;
    currency?: string;
    /** Update batches (change existing items): how many items and values changed. */
    mode?: 'create' | 'update' | 'jmri_roster';
    changed?: number;
    changes?: number;
    /** JMRI roster batches: locos updated and added. */
    update?: number;
    create?: number;
  };
}

export const letters = (i: number) => {
  let n = i + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
};
export const index = (l: string) => [...l].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
const filled = (v: CellValue | undefined) => v !== null && v !== undefined && String(v).trim() !== '';

/** First row with at least two text cells, its first filled column, and the run of filled headers after it. */
export function detectTable(rows: CellValue[][], startRow?: number, startCol?: number) {
  const headerIdx =
    startRow !== undefined
      ? startRow - 1
      : Math.max(
          0,
          rows.findIndex((r) => r.filter((c) => typeof c === 'string').length >= 2),
        );
  const header = rows[headerIdx] ?? [];
  const first = startCol ?? Math.max(0, header.findIndex(filled));
  let last = first;
  while (last + 1 < header.length && filled(header[last + 1])) last++;
  return { headerRow: headerIdx + 1, firstColumn: letters(first), lastColumn: letters(last) };
}

function guessCategory(sheetName: string): Category {
  const n = sheetName.toLowerCase();
  if (/loco|engine/.test(n)) return 'locomotive';
  if (/track/.test(n)) return 'track';
  if (/struct|build/.test(n)) return 'structure';
  if (/electr|dcc/.test(n)) return 'electronics';
  if (/scener|\btree|landscap/.test(n)) return 'scenery';
  if (/vehicle/.test(n)) return 'vehicle';
  if (/figure|people/.test(n)) return 'figure';
  if (/accessor/.test(n)) return 'accessory';
  if (/rolling|car|freight/.test(n)) return 'rolling_stock';
  return 'rolling_stock';
}

/** Import fields as options; each label is translated (`import:field.<key>`), English from packages/shared. */
const FIELD_OPTIONS = (Object.entries(IMPORT_FIELDS) as [ImportField, { label: string }][]).map(([value, f]) => ({
  value,
  get label() {
    return tKey(`import:field.${value}`, { defaultValue: f.label });
  },
}));

const TABS = ['spreadsheet', 'railtally', 'jmri'] as const;
type ImportTab = (typeof TABS)[number];

export function ImportPage() {
  const { collectionId = '' } = useParams();
  const { t } = useTranslation(['import', 'common']);
  usePageTitle(t('page.title'));
  const queryClient = useQueryClient();
  // Which kind of file (?tab=railtally / jmri), so other pages and the guide can link straight to it.
  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = searchParams.get('tab');
  const tab: ImportTab = TABS.find((x) => x === tabParam) ?? 'spreadsheet';
  const [step, setStep] = useState(0);
  const [file, setFile] = useState<UploadedFile | null>(null);
  const [sheetIndex, setSheetIndex] = useState<number | null>(null);
  const [mapping, setMapping] = useState<Mapping | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [updatePlan, setUpdatePlan] = useState<UpdatePlan | null>(null);
  const [busy, setBusy] = useState(false);
  // The mapping the preview on screen was made from, and the newest preview asked for: Import
  // sends exactly what was previewed, and an older answer arriving late is ignored (Codex
  // adversarial review 2026-12-10).
  const [previewed, setPreviewed] = useState<(Mapping & { dateOrder: string }) | null>(null);
  const planSeq = useRef(0);
  /**
   * One per preview: an import sent again (a lost reply, a double click) isn't imported twice.
   * uuidv7 rather than crypto.randomUUID, which browsers only offer over HTTPS (Codex review).
   */
  const [requestId, setRequestId] = useState<string>(() => uuidv7());
  const [done, setDone] = useState<Batch | null>(null);
  const [created, setCreated] = useState<CreatedRef[]>([]);
  const settings = useSettings(collectionId);
  // How text dates in the sheet are read: the collection setting, or the browser's way for "auto".
  const dateOrderSetting = settings.data?.settings['import.date_order'] ?? 'auto';
  const dateOrder = dateOrderSetting === 'auto' ? browserDateOrder() : dateOrderSetting;
  const scales = useReferenceList(collectionId, 'scale');
  const makers = useReferenceList(collectionId, 'manufacturer');
  const roads = useReferenceList(collectionId, 'road_name');
  const carTypes = useReferenceList(collectionId, 'car_type');
  const [confirmUndo, setConfirmUndo] = useState<Batch | null>(null);

  const grid = useQuery({
    queryKey: [collectionId, 'import-sheet', file?.fileId, sheetIndex],
    queryFn: () =>
      api<{ name: string; rowCount: number; rows: CellValue[][] }>(
        inCollection(collectionId, `/imports/files/${file?.fileId}/sheets/${sheetIndex}?rows=80`),
      ),
    enabled: Boolean(file) && sheetIndex !== null,
  });
  const history = useQuery({
    queryKey: [collectionId, 'imports'],
    queryFn: async () => (await api<{ items: Batch[] }>(inCollection(collectionId, '/imports'))).items,
  });

  const rows = grid.data?.rows ?? [];
  const headers = useMemo(() => {
    if (!mapping) return [];
    const header = rows[mapping.headerRow - 1] ?? [];
    const out: { col: string; header: CellValue; samples: CellValue[] }[] = [];
    for (let i = index(mapping.firstColumn); i <= index(mapping.lastColumn); i++) {
      out.push({
        col: letters(i),
        header: header[i] ?? null,
        samples: rows
          .slice(mapping.headerRow, mapping.headerRow + 40)
          .map((r) => r[i] ?? null)
          .filter(filled)
          .slice(0, 3),
      });
    }
    return out;
  }, [rows, mapping]);

  // Another file or sheet: a preview still on its way is of the old one, so its answer is dropped
  // as soon as the choice changes, before the new sheet has loaded (Codex reviews of dc5554b).
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on a new file or sheet only
  useEffect(() => {
    planSeq.current++;
    setBusy(false);
    setPlan(null);
    setUpdatePlan(null);
    setPreviewed(null);
  }, [file?.fileId, sheetIndex]);

  // A new sheet: guess the table and the column meanings.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new sheet resets the guesses; a settings refresh must not wipe the user's choices
  useEffect(() => {
    if (!grid.data || !file || sheetIndex === null) return;
    const t = detectTable(grid.data.rows);
    const above = (grid.data.rows[t.headerRow - 2] ?? []).map((c) => String(c ?? '')).join(' ');
    setMapping({
      ...t,
      defaults: {
        category: guessCategory(grid.data.name),
        status: /pre.?order/i.test(above) ? 'preordered' : 'owned',
        scaleId: settings.data?.settings['items.default_scale_id'] ?? null,
      },
      columns: {},
      splitProductLine: true,
    });
  }, [grid.data, file, sheetIndex]);

  const suggested = (m: Mapping, hs: typeof headers) => {
    const guesses = suggestFields(hs.map((h) => h.header));
    const used = new Set<ImportField>();
    const columns: Mapping['columns'] = {};
    hs.forEach((h, i) => {
      const existing = m.columns[h.col];
      let field = existing?.field ?? guesses[i] ?? 'ignore';
      if (field !== 'ignore' && used.has(field)) field = 'ignore';
      used.add(field);
      columns[h.col] = { field, ...(existing?.values ? { values: existing.values } : {}) };
    });
    return columns;
  };

  const savedMappings = useQuery({
    queryKey: [collectionId, 'import-mappings', headers.map((h) => h.header).join('|')],
    queryFn: async () =>
      (
        await api<{ items: { id: string; name: string; headerFingerprint: string; config: Mapping }[] }>(
          inCollection(
            collectionId,
            `/import-mappings?fingerprint=${encodeURIComponent(headerFingerprint(headers.map((h) => h.header)))}`,
          ),
        )
      ).items,
    enabled: step === 2 && headers.length > 0,
  });
  const matchingSaved = savedMappings.data?.find(
    (m) => m.headerFingerprint === headerFingerprint(headers.map((h) => h.header)),
  );

  const upload = async (f: File | null) => {
    if (!f) return;
    setBusy(true);
    try {
      const form = new FormData();
      form.set('file', f);
      const res = await apiUpload<UploadedFile>(inCollection(collectionId, '/imports/files'), form);
      setFile(res);
      setSheetIndex(res.sheets[0]?.index ?? null);
      setStep(1);
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('page.uploadFailed') });
    } finally {
      setBusy(false);
    }
  };

  /** False when the preview failed (a newer one taking over counts as fine). */
  const runPlan = async (m: Mapping): Promise<boolean> => {
    const seq = ++planSeq.current;
    setBusy(true);
    try {
      const result = await api<Plan | UpdatePlan>(inCollection(collectionId, '/imports/plan'), {
        method: 'POST',
        body: { fileId: file?.fileId, sheet: sheetIndex, mapping: { ...m, dateOrder } },
      });
      if (seq !== planSeq.current) return true;
      setPreviewed({ ...m, dateOrder });
      setRequestId(uuidv7());
      if ('mode' in result && result.mode === 'update') {
        setUpdatePlan(result);
        setPlan(null);
      } else {
        setPlan(result as Plan);
        setUpdatePlan(null);
      }
      setStep(3);
      return true;
    } catch (err) {
      if (seq !== planSeq.current) return true;
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('page.previewFailed') });
      return false;
    } finally {
      if (seq === planSeq.current) setBusy(false);
    }
  };
  /** The preview on screen is of the mapping as it is now (the name to save it under aside). */
  const upToDate =
    previewed !== null && mapping !== null && previewed.dateOrder === dateOrder && sameMapping(previewed, mapping);

  /** Settles what one cell text means (an entry id, "new", a list value or null) and re-runs the preview. */
  const pickValue = (field: ImportField, raw: string, id: string | null) => {
    if (!mapping) return;
    const col = Object.entries(mapping.columns).find(([, c]) => c.field === field)?.[0];
    if (!col) return;
    const spec = mapping.columns[col] ?? { field };
    const next = {
      ...mapping,
      columns: { ...mapping.columns, [col]: { ...spec, values: { ...spec.values, [raw]: id } } },
    };
    setMapping(next);
    void runPlan(next);
  };
  /** Ticks or unticks one sheet row in the preview and re-runs it, so the counts follow. */
  const includeRow = (row: number, include: boolean) => {
    if (!mapping) return;
    const skip = new Set(mapping.skipRows ?? []);
    if (include) skip.delete(row);
    else skip.add(row);
    const next = { ...mapping, skipRows: skip.size ? [...skip].sort((a, b) => a - b) : undefined };
    setMapping(next);
    // A failed preview puts the tick back, so the boxes and what Import sends never disagree
    // (Antigravity review of dc5554b).
    void runPlan(next).then((ok) => {
      if (!ok) setMapping((now) => (now === next ? mapping : now));
    });
  };

  const apply = async () => {
    if (!mapping || !upToDate) return;
    setBusy(true);
    try {
      const res = await api<{ batch: Batch; createdReferences?: CreatedRef[] }>(
        inCollection(collectionId, '/imports'),
        {
          method: 'POST',
          body: { fileId: file?.fileId, sheet: sheetIndex, mapping: { ...mapping, dateOrder }, requestId },
          timeoutMs: LONG_TIMEOUT_MS,
        },
      );
      setDone(res.batch);
      setCreated(res.createdReferences ?? []); // an update creates no list entries
      setStep(4);
      await queryClient.invalidateQueries({ queryKey: [collectionId] });
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('page.importFailed') });
    } finally {
      setBusy(false);
    }
  };

  const undo = async (id: string) => {
    try {
      const r = await api<{ removed: number; keptReferences: string[]; kept?: UndoKept[] }>(
        inCollection(collectionId, `/imports/${id}/undo`),
        { method: 'POST', timeoutMs: LONG_TIMEOUT_MS },
      );
      await queryClient.invalidateQueries({ queryKey: [collectionId] });
      const keptRecords = r.kept?.length ?? 0;
      notifications.show({
        message: t('page.undone', {
          count: r.removed,
          what:
            r.keptReferences === undefined || r.keptReferences.length === 0
              ? t('page.undoneChanged')
              : t('page.undoneTrashed'),
          kept: keptRecords ? t('page.undoneKept', { count: keptRecords }) : '',
          keptLists: r.keptReferences?.length ? t('page.undoneKeptLists', { count: r.keptReferences.length }) : '',
        }),
      });
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('page.undoFailed') });
    }
  };

  const clearHistory = async () => {
    try {
      const r = await api<{ cleared: number }>(inCollection(collectionId, '/imports/clear-history'), {
        method: 'POST',
      });
      await queryClient.invalidateQueries({ queryKey: [collectionId, 'imports'] });
      notifications.show({ message: t('page.cleared', { count: r.cleared }) });
    } catch (err) {
      notifications.show({
        color: 'red',
        message: err instanceof ApiError ? err.message : t('page.clearFailed'),
      });
    }
  };
  const undoneCount = (history.data ?? []).filter((b) => b.status !== 'applied').length;

  const reset = () => {
    setFile(null);
    setSheetIndex(null);
    setMapping(null);
    setPlan(null);
    setUpdatePlan(null);
    setDone(null);
    setCreated([]);
    setStep(0);
  };

  return (
    <Stack gap="md" pb="xl">
      <Title order={2}>{t('page.title')}</Title>
      <Tabs
        value={tab}
        onChange={(v) => setSearchParams(v && v !== 'spreadsheet' ? { tab: v } : {}, { replace: true })}
        keepMounted={false}
      >
        {/* The tabs hide while a spreadsheet import is under way, so the steps have the page. */}
        {step === 0 && (
          <Tabs.List mb="md">
            <Tabs.Tab value="spreadsheet" leftSection={<IconFileSpreadsheet size={16} />}>
              {t('page.tab.spreadsheet')}
            </Tabs.Tab>
            <Tabs.Tab value="railtally" leftSection={<IconFileZip size={16} />}>
              {t('page.tab.railtally')}
            </Tabs.Tab>
            <Tabs.Tab value="jmri" leftSection={<IconTrain size={16} />}>
              {t('page.tab.jmri')}
            </Tabs.Tab>
          </Tabs.List>
        )}

        <Tabs.Panel value="railtally">
          <ItemsFileImport collectionId={collectionId} />
        </Tabs.Panel>

        <Tabs.Panel value="jmri">
          <JmriTab collectionId={collectionId} />
        </Tabs.Panel>

        <Tabs.Panel value="spreadsheet">
          <Stepper
            active={step}
            size="sm"
            allowNextStepsSelect={false}
            onStepClick={(s) => s < step && step < 4 && setStep(s)}
          >
            <Stepper.Step label={t('page.step.file')}>
              <Paper withBorder p="lg" radius="md">
                <Stack align="center" gap="sm">
                  <IconFileSpreadsheet size={40} stroke={1.3} />
                  <Text>{t('page.chooseHint')}</Text>
                  <Text size="sm" c="dimmed">
                    {t('page.safeHint')}
                  </Text>
                  <FileButton
                    onChange={upload}
                    accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  >
                    {(props) => (
                      <Button {...props} leftSection={<IconUpload size={16} />} loading={busy}>
                        {t('page.chooseFile')}
                      </Button>
                    )}
                  </FileButton>
                </Stack>
              </Paper>
            </Stepper.Step>

            <Stepper.Step label={t('page.step.table')}>
              {file && (
                <Stack gap="sm">
                  <Group align="flex-end" wrap="wrap">
                    <Select
                      label={t('page.sheet')}
                      data={file.sheets.map((s) => ({
                        value: String(s.index),
                        label: t('page.sheetOption', { name: s.name, count: s.rowCount }),
                      }))}
                      value={sheetIndex === null ? null : String(sheetIndex)}
                      onChange={(v) => {
                        setMapping(null);
                        setSheetIndex(v === null ? null : Number(v));
                      }}
                      allowDeselect={false}
                      w={260}
                    />
                    {mapping && (
                      <>
                        <NumberInput
                          label={t('page.headerRow')}
                          min={1}
                          w={110}
                          value={mapping.headerRow}
                          onChange={(v) => {
                            const r = Number(v) || 1;
                            setMapping({
                              ...mapping,
                              ...detectTable(rows, r, index(mapping.firstColumn)),
                              columns: {},
                              skipRows: undefined, // a new block: earlier unticks don't carry over
                            });
                          }}
                        />
                        <TextInput
                          label={t('page.fromColumn')}
                          w={100}
                          value={mapping.firstColumn}
                          onChange={(e) => {
                            const c = e.currentTarget.value.toUpperCase().replace(/[^A-Z]/g, '');
                            if (c)
                              setMapping({
                                ...mapping,
                                ...detectTable(rows, mapping.headerRow, index(c)),
                                columns: {},
                                skipRows: undefined,
                              });
                          }}
                        />
                        <TextInput
                          label={t('page.toColumn')}
                          w={100}
                          value={mapping.lastColumn}
                          onChange={(e) => {
                            const c = e.currentTarget.value.toUpperCase().replace(/[^A-Z]/g, '');
                            if (c) setMapping({ ...mapping, lastColumn: c, columns: {}, skipRows: undefined });
                          }}
                        />
                        <Select
                          label={t('page.itemsAre')}
                          data={categoryOptions()}
                          value={mapping.defaults.category}
                          onChange={(v) =>
                            v && setMapping({ ...mapping, defaults: { ...mapping.defaults, category: v as Category } })
                          }
                          allowDeselect={false}
                          w={160}
                        />
                        <Select
                          label={t('page.status')}
                          data={(['owned', 'preordered', 'wishlist', 'draft'] as const).map((s) => ({
                            value: s,
                            label: STATUS_LABELS[s],
                          }))}
                          value={mapping.defaults.status}
                          onChange={(v) =>
                            v &&
                            setMapping({
                              ...mapping,
                              defaults: { ...mapping.defaults, status: v as Mapping['defaults']['status'] },
                            })
                          }
                          allowDeselect={false}
                          w={140}
                        />
                        <Select
                          label={t('page.scale')}
                          description={t('page.scaleHint')}
                          placeholder={t('page.none')}
                          data={(scales.data ?? [])
                            .filter((x) => {
                              const mine = settings.data?.settings['scales.mine'] ?? [];
                              return mine.length === 0 || mine.includes(x.id);
                            })
                            .map((x) => ({ value: x.id, label: x.name }))}
                          value={mapping.defaults.scaleId ?? null}
                          onChange={(v) => setMapping({ ...mapping, defaults: { ...mapping.defaults, scaleId: v } })}
                          clearable
                          searchable
                          w={170}
                        />
                      </>
                    )}
                  </Group>
                  <Text size="sm" c="dimmed">
                    {t('page.blockHint')}
                  </Text>
                  {grid.isPending ? <Loading /> : mapping && <Grid rows={rows} mapping={mapping} />}
                  <Group justify="space-between">
                    <Button variant="default" onClick={reset}>
                      {t('page.startOver')}
                    </Button>
                    <Button
                      disabled={!mapping}
                      onClick={() => {
                        if (!mapping) return;
                        const columns = suggested(mapping, headers);
                        const hasIds = Object.values(columns).some((c) => c.field === 'railtallyId');
                        setMapping({ ...mapping, columns, mode: mapping.mode ?? (hasIds ? 'update' : 'create') });
                        setStep(2);
                      }}
                    >
                      {t('page.nextColumns')}
                    </Button>
                  </Group>
                </Stack>
              )}
            </Stepper.Step>

            <Stepper.Step label={t('page.step.columns')}>
              {mapping && (
                <Stack gap="sm">
                  <SegmentedControl
                    aria-label={t('page.modeLabel')}
                    value={mapping.mode ?? 'create'}
                    onChange={(v) =>
                      // Unticking rows is only for importing new items.
                      setMapping({
                        ...mapping,
                        mode: v as 'create' | 'update',
                        skipRows: v === 'update' ? undefined : mapping.skipRows,
                      })
                    }
                    data={[
                      { value: 'create', label: t('page.addNew') },
                      { value: 'update', label: t('page.updateExisting') },
                    ]}
                    style={{ alignSelf: 'flex-start' }}
                  />
                  {mapping.mode === 'update' && (
                    <Text size="sm" c="dimmed">
                      {t('page.updateHint')}
                    </Text>
                  )}
                  {matchingSaved && (
                    <Alert color="brass">
                      <Group justify="space-between">
                        <Text size="sm">{t('page.seenBefore', { name: matchingSaved.name })}</Text>
                        <Button
                          size="xs"
                          variant="light"
                          onClick={() => setMapping({ ...matchingSaved.config, saveAs: null })}
                        >
                          {t('page.useThose')}
                        </Button>
                      </Group>
                    </Alert>
                  )}
                  <Table>
                    <Table.Thead>
                      <Table.Tr>
                        <Table.Th w={60}>{t('page.column')}</Table.Th>
                        <Table.Th>{t('page.header')}</Table.Th>
                        <Table.Th>{t('page.examples')}</Table.Th>
                        <Table.Th w={260}>{t('page.importAs')}</Table.Th>
                      </Table.Tr>
                    </Table.Thead>
                    <Table.Tbody>
                      {headers.map((h) => (
                        <Table.Tr key={h.col}>
                          <Table.Td ff="monospace">{h.col}</Table.Td>
                          <Table.Td>{String(h.header ?? '')}</Table.Td>
                          <Table.Td>
                            <Text size="xs" c="dimmed" lineClamp={1}>
                              {h.samples
                                .map((s) =>
                                  typeof s === 'number' && !Number.isInteger(s)
                                    ? String(Number(s.toFixed(4)))
                                    : String(s),
                                )
                                .join(' · ')}
                            </Text>
                          </Table.Td>
                          <Table.Td>
                            <Select
                              size="xs"
                              aria-label={t('page.importAsLabel', { column: String(h.header ?? '') || h.col })}
                              data={FIELD_OPTIONS}
                              value={mapping.columns[h.col]?.field ?? 'ignore'}
                              allowDeselect={false}
                              searchable
                              onChange={(v) =>
                                setMapping({
                                  ...mapping,
                                  columns: { ...mapping.columns, [h.col]: { field: (v ?? 'ignore') as ImportField } },
                                })
                              }
                            />
                          </Table.Td>
                        </Table.Tr>
                      ))}
                    </Table.Tbody>
                  </Table>
                  <Text size="xs" c="dimmed">
                    {t('page.tip')}
                  </Text>
                  <Group justify="space-between">
                    <Button variant="default" onClick={() => setStep(1)}>
                      {t('page.back')}
                    </Button>
                    <Button onClick={() => runPlan(mapping)} loading={busy}>
                      {t('page.preview')}
                    </Button>
                  </Group>
                </Stack>
              )}
            </Stepper.Step>

            <Stepper.Step label={t('page.step.preview')}>
              {updatePlan && mapping && (
                <Stack gap="sm">
                  <ImportUpdatePreview plan={updatePlan} />
                  <Group justify="space-between">
                    <Button variant="default" onClick={() => setStep(2)}>
                      {t('page.back')}
                    </Button>
                    <Button onClick={apply} loading={busy} disabled={!upToDate || updatePlan.counts.changed === 0}>
                      {t('page.updateItems', { count: updatePlan.counts.changed })}
                    </Button>
                  </Group>
                </Stack>
              )}
              {plan && mapping && (
                <Stack gap="sm">
                  <SimpleGrid cols={{ base: 2, sm: 5 }}>
                    <Stat label={t('page.items')} value={plan.counts.items} />
                    <Stat label={t('page.newProducts')} value={plan.counts.newProducts} />
                    <Stat label={t('page.orders')} value={plan.counts.orders} />
                    <Stat label={t('page.skipped')} value={plan.counts.skipped} />
                    <Stat label={t('page.totalCost')} value={formatMoney(plan.totalCostMinor, plan.currency)} />
                  </SimpleGrid>
                  {(plan.counts.joinedOrders ?? 0) > 0 && (
                    <Text size="sm" c="dimmed">
                      {t('page.joinedOrders', { count: plan.counts.joinedOrders })}
                    </Text>
                  )}
                  {(plan.series?.links ?? 0) > 0 && (
                    <Text size="sm" c="dimmed">
                      {t('page.seriesLinks', { count: plan.series?.links, entries: plan.series?.newEntries })}
                      {(plan.series?.linksToExisting ?? 0) > 0 &&
                        ` ${t('page.seriesExisting', { count: plan.series?.linksToExisting, owned: plan.series?.ownedJoining })}`}
                    </Text>
                  )}
                  {(plan.listValues?.length ?? 0) > 0 && (
                    <ListValues
                      values={plan.listValues ?? []}
                      defaults={mapping.defaults}
                      onPick={(field, raw, value) => pickValue(field, raw, value)}
                    />
                  )}
                  {plan.guessedReferences.length > 0 && (
                    <Paper withBorder p="sm" radius="md">
                      <Text fw={500} size="sm" mb={4}>
                        {t('page.guesses', { count: plan.guessedReferences.length })}
                      </Text>
                      <Text size="xs" c="dimmed" mb="xs">
                        {t('page.guessesHint')}
                      </Text>
                      <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs">
                        {plan.guessedReferences.map((r) => (
                          <NewEntry
                            key={`${r.kind}:${r.raw}`}
                            collectionId={collectionId}
                            entry={{ kind: r.kind, name: r.raw, raw: r.raw, field: r.field }}
                            picked={r.id}
                            onPick={(id) => pickValue(r.field, r.raw, id)}
                          />
                        ))}
                      </SimpleGrid>
                    </Paper>
                  )}
                  {plan.newReferences.length > 0 && (
                    <Paper withBorder p="sm" radius="md">
                      <Text fw={500} size="sm" mb={4}>
                        {t('page.newEntries', { count: plan.newReferences.length })}
                      </Text>
                      <Text size="xs" c="dimmed" mb="xs">
                        {t('page.newEntriesHint')}
                      </Text>
                      <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs">
                        {plan.newReferences.map((r) => (
                          <NewEntry
                            key={`${r.kind}:${r.raw}`}
                            collectionId={collectionId}
                            entry={r}
                            onPick={(id) => pickValue(r.field, r.raw, id)}
                          />
                        ))}
                      </SimpleGrid>
                    </Paper>
                  )}
                  <ImportPreviewRows
                    rows={plan.rows}
                    currency={plan.currency}
                    names={{ manufacturer: makers.data, carType: carTypes.data, roadName: roads.data }}
                    // Only a preview of the current choices can be ticked (a late one isn't).
                    busy={busy || !upToDate}
                    onInclude={includeRow}
                  />
                  <TextInput
                    label={t('page.remember')}
                    description={t('page.rememberHint')}
                    placeholder={t('page.rememberPlaceholder')}
                    value={mapping.saveAs ?? ''}
                    onChange={(e) => setMapping({ ...mapping, saveAs: e.currentTarget.value || null })}
                    maw={360}
                  />
                  <Group justify="space-between">
                    <Button variant="default" onClick={() => setStep(2)}>
                      {t('page.back')}
                    </Button>
                    <Button onClick={apply} loading={busy} disabled={!upToDate || plan.counts.items === 0}>
                      {t('page.importItems', { count: plan.counts.items })}
                    </Button>
                  </Group>
                </Stack>
              )}
            </Stepper.Step>

            <Stepper.Completed>
              {done && (
                <Paper withBorder p="lg" radius="md">
                  <Stack gap="sm">
                    {done.summary.mode === 'update' ? (
                      <>
                        <Title order={4}>{t('page.updatedTitle', { count: done.summary.changed ?? 0 })}</Title>
                        <Text size="sm">{t('page.updatedBody', { count: done.summary.changes ?? 0 })}</Text>
                      </>
                    ) : (
                      <>
                        <Title order={4}>{t('page.importedTitle', { count: done.summary.items ?? 0 })}</Title>
                        <Text size="sm">
                          {t('page.importedBody', {
                            amount: formatMoney(done.summary.totalCostMinor ?? 0, done.summary.currency ?? 'USD'),
                          })}
                        </Text>
                      </>
                    )}
                    {created.length > 0 && <NewEntries collectionId={collectionId} entries={created} />}
                    <Group>
                      <Button component={Link} to={`/c/${collectionId}/items`}>
                        {t('page.seeItems')}
                      </Button>
                      <Button variant="default" onClick={reset}>
                        {t('page.another')}
                      </Button>
                      <Button variant="subtle" color="red" onClick={() => setConfirmUndo(done)}>
                        {t('page.undoThis')}
                      </Button>
                    </Group>
                  </Stack>
                </Paper>
              )}
            </Stepper.Completed>
          </Stepper>
        </Tabs.Panel>
      </Tabs>

      {confirmUndo && (
        <Modal opened onClose={() => setConfirmUndo(null)} title={t('page.undoTitle')}>
          <Stack>
            <Text size="sm">
              {confirmUndo.summary.mode === 'update'
                ? t('page.undoUpdate', { count: confirmUndo.summary.changed ?? 0 })
                : confirmUndo.summary.mode === 'jmri_roster'
                  ? t('page.undoRoster', {
                      updated: confirmUndo.summary.update ?? 0,
                      added: confirmUndo.summary.create ?? 0,
                    })
                  : t('page.undoSheet', { count: confirmUndo.summary.items ?? 0, sheet: confirmUndo.summary.sheet })}
            </Text>
            {confirmUndo.summary.mode !== 'update' && (
              <UndoKeptList collectionId={collectionId} batchId={confirmUndo.id} />
            )}
            <Group justify="flex-end">
              <Button variant="default" onClick={() => setConfirmUndo(null)}>
                {t('page.keep')}
              </Button>
              <Button
                color="red"
                onClick={async () => {
                  const b = confirmUndo;
                  setConfirmUndo(null);
                  await undo(b.id);
                  if (done?.id === b.id) reset();
                }}
              >
                {t('page.undoButton')}
              </Button>
            </Group>
          </Stack>
        </Modal>
      )}

      {step === 0 && (history.data ?? []).length > 0 && (
        <Paper withBorder p="md" radius="md">
          <Group justify="space-between" mb="xs">
            <Title order={5}>{t('page.past')}</Title>
            {undoneCount > 0 && (
              <Button size="xs" variant="subtle" color="gray" onClick={clearHistory}>
                {t('page.clearUndone', { count: undoneCount })}
              </Button>
            )}
          </Group>
          <Table>
            <Table.Tbody>
              {(history.data ?? []).map((b) => (
                <Table.Tr key={b.id}>
                  <Table.Td>
                    <Text size="sm">
                      {b.summary.mode === 'jmri_roster'
                        ? t('page.historyRoster', { file: b.sourceFilename ?? 'roster.xml' })
                        : t('page.historySheet', {
                            file: b.sourceFilename ?? t('page.spreadsheet'),
                            sheet: b.summary.sheet,
                          })}
                    </Text>
                    <Text size="xs" c="dimmed">
                      {new Date(b.createdAt).toLocaleString()} ·{' '}
                      {b.summary.mode === 'update'
                        ? t('page.historyUpdated', { count: b.summary.changed ?? 0 })
                        : b.summary.mode === 'jmri_roster'
                          ? t('page.historyRosterCounts', {
                              updated: b.summary.update ?? 0,
                              added: b.summary.create ?? 0,
                            })
                          : t('page.historyItems', { count: b.summary.items ?? 0 })}
                    </Text>
                  </Table.Td>
                  <Table.Td>
                    <Badge variant="light" color={b.status === 'applied' ? 'rtgreen' : 'gray'}>
                      {b.status === 'applied' ? t('page.imported') : t('page.undone2')}
                    </Badge>
                  </Table.Td>
                  <Table.Td w={90}>
                    {b.status === 'applied' && (
                      <Button size="xs" variant="subtle" color="red" onClick={() => setConfirmUndo(b)}>
                        {t('page.undo')}
                      </Button>
                    )}
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Paper>
      )}
    </Stack>
  );
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <Paper withBorder p="sm" radius="md">
      <Text size="xs" c="dimmed">
        {label}
      </Text>
      <Text fw={600}>{value}</Text>
    </Paper>
  );
}

/** The sheet as a grid, with the chosen table highlighted. */
interface CreatedRef {
  kind: string;
  id: string;
  name: string;
}

/** A list kind's singular name, in the current language. */
const kindOne = (kind: string) => LIST_GROUPS.flatMap((g) => g.kinds).find((k) => k.kind === kind)?.one;

/**
 * The list entries this import added, with only a name. Offer to fill in the rest now
 * (a road name's kind and reporting mark, a maker's categories…) instead of hunting for
 * them in Lists later.
 */
function NewEntries({ collectionId, entries }: { collectionId: string; entries: CreatedRef[] }) {
  const { t } = useTranslation('import');
  const [editing, setEditing] = useState<CreatedRef | null>(null);
  // Road names first: they are the ones that almost always need a kind or reporting mark.
  const sorted = [...entries].sort((a, b) => Number(b.kind === 'road_name') - Number(a.kind === 'road_name'));
  return (
    <Paper withBorder p="md" radius="md">
      <Stack gap="xs">
        <div>
          <Text fw={600}>{t('page.newEntriesDone', { count: entries.length })}</Text>
          <Text size="sm" c="dimmed">
            {t('page.newEntriesDoneHint')}
          </Text>
        </div>
        {sorted.map((e) => (
          <Group key={e.id} justify="space-between" wrap="nowrap">
            <Text size="sm">
              <Text span c="dimmed" size="sm">
                {t('page.kindLine', { kind: kindOne(e.kind) ?? e.kind })}
              </Text>{' '}
              {e.name}
            </Text>
            <Button size="xs" variant="light" onClick={() => setEditing(e)}>
              {t('page.edit')}
            </Button>
          </Group>
        ))}
      </Stack>
      {editing && <EditCreated collectionId={collectionId} entry={editing} onClose={() => setEditing(null)} />}
    </Paper>
  );
}

function EditCreated({
  collectionId,
  entry,
  onClose,
}: {
  collectionId: string;
  entry: CreatedRef;
  onClose: () => void;
}) {
  const list = useReferenceList(collectionId, entry.kind);
  const row = list.data?.find((r) => r.id === entry.id);
  if (!row) return null;
  return (
    <RefEntryModal
      collectionId={collectionId}
      kind={entry.kind}
      kindLabel={kindOne(entry.kind) ?? i18n.t('import:page.entry')}
      entry={row}
      onClose={onClose}
    />
  );
}

/** Display name for a planned row's list entry ("(new)" marks one the import will add). */
function Grid({ rows, mapping }: { rows: CellValue[][]; mapping: Mapping }) {
  const width = Math.min(Math.max(0, ...rows.map((r) => r.length)), 40);
  const first = index(mapping.firstColumn);
  const last = index(mapping.lastColumn);
  return (
    <ScrollArea h={380} type="auto">
      <Table withColumnBorders fz="xs" verticalSpacing={2} horizontalSpacing={6}>
        <Table.Thead>
          <Table.Tr>
            <Table.Th />
            {Array.from({ length: width }, (_, i) => (
              <Table.Th key={letters(i)} ff="monospace" c="dimmed">
                {letters(i)}
              </Table.Th>
            ))}
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {rows.map((r, ri) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: spreadsheet rows are positional
            <Table.Tr key={ri}>
              <Table.Td c="dimmed" ff="monospace">
                {ri + 1}
              </Table.Td>
              {Array.from({ length: width }, (_, ci) => {
                const inside = ci >= first && ci <= last && ri + 1 >= mapping.headerRow;
                const isHeader = inside && ri + 1 === mapping.headerRow;
                return (
                  <Table.Td
                    key={letters(ci)}
                    style={{
                      background: isHeader
                        ? 'var(--mantine-color-rtgreen-light)'
                        : inside
                          ? 'var(--mantine-color-default-hover)'
                          : undefined,
                      fontWeight: isHeader ? 600 : undefined,
                      whiteSpace: 'nowrap',
                      maxWidth: 180,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {r[ci] === null || r[ci] === undefined ? '' : String(r[ci])}
                  </Table.Td>
                );
              })}
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </ScrollArea>
  );
}

function NewEntry({
  collectionId,
  entry,
  picked,
  onPick,
}: {
  collectionId: string;
  entry: Plan['newReferences'][number];
  /** The entry already chosen (a best guess); otherwise "Add new". */
  picked?: string;
  onPick: (id: string) => void;
}) {
  const { t } = useTranslation('import');
  const list = useReferenceList(collectionId, entry.kind);
  return (
    <Group gap="xs" wrap="nowrap">
      <Text size="sm" style={{ flex: 1 }} lineClamp={2} title={entry.name}>
        <Text span c="dimmed" size="xs">
          {t('page.kindLine', { kind: kindOne(entry.kind) ?? entry.kind.replace('_', ' ') })}{' '}
        </Text>
        {entry.name}
      </Text>
      <Select
        size="xs"
        w={200}
        aria-label={t('page.newEntryLabel', { name: entry.name })}
        searchable
        data={[
          { value: 'new', label: t('page.addNewOption') },
          ...(list.data ?? []).map((r) => ({ value: r.id, label: r.name })),
        ]}
        value={picked ?? 'new'}
        onChange={(v) => v && v !== (picked ?? 'new') && onPick(v)}
        allowDeselect={false}
      />
    </Group>
  );
}

interface UndoKept {
  type: 'item' | 'order' | 'product' | 'series_entry';
  id: string;
  name: string | null;
  reason: string;
}

const KEPT_TYPE: Record<UndoKept['type'], string> = labelMap('import:page.keptType', [
  'item',
  'order',
  'product',
  'series_entry',
]);

/** What undo will leave in place because it was used since the import, and why. */
function UndoKeptList({ collectionId, batchId }: { collectionId: string; batchId: string }) {
  const { t } = useTranslation('import');
  const preview = useQuery({
    queryKey: [collectionId, 'imports', batchId, 'undo-preview'],
    queryFn: () => api<{ kept: UndoKept[] }>(inCollection(collectionId, `/imports/${batchId}/undo-preview`)),
  });
  if (preview.isPending) return <Loading size="sm" />;
  const kept = preview.data?.kept ?? [];
  if (kept.length === 0) {
    return (
      <Text size="sm" c="dimmed">
        {t('page.nothingUsed')}
      </Text>
    );
  }
  return (
    <Alert color="blue" variant="light" title={t('page.willStay', { count: kept.length })}>
      <Stack gap={4}>
        {kept.map((k) => (
          <Text size="sm" key={`${k.type}:${k.id}`}>
            <Trans
              t={t}
              i18nKey="page.keptRow"
              values={{ type: KEPT_TYPE[k.type], name: k.name ?? t('page.noName'), reason: k.reason }}
              components={{ b: <b /> }}
            />
          </Text>
        ))}
      </Stack>
    </Alert>
  );
}

/**
 * Items from another RailTally (decided 2026-11-28): the file made by "Move or give away → As a
 * file". The items are added here with what came along; list entries are matched by name.
 */
function ItemsFileImport({ collectionId }: { collectionId: string }) {
  const { t } = useTranslation('import');
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  /** The file already imported here, waiting for "Import again" (W12). */
  const [repeat, setRepeat] = useState<{ file: File; importedAt: number } | null>(null);
  const upload = async (file: File | null, again = false) => {
    if (!file) return;
    setBusy(true);
    setRepeat(null);
    try {
      const form = new FormData();
      form.set('file', file);
      if (again) form.set('again', 'true');
      const r = await apiUpload<{ itemIds: string[]; createdReferences: number; photos: number }>(
        inCollection(collectionId, '/items/transfer-import'),
        form,
      );
      await queryClient.invalidateQueries({ queryKey: [collectionId] });
      notifications.show({
        message: t('page.fileAdded', {
          count: r.itemIds.length,
          photos: r.photos ? t('page.filePhotos', { count: r.photos }) : '',
          lists: r.createdReferences ? t('page.fileLists', { count: r.createdReferences }) : '',
        }),
      });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'already_imported') {
        const at = err.details.importedAt;
        setRepeat({ file, importedAt: typeof at === 'number' ? at : Date.now() });
        return;
      }
      notifications.show({
        color: 'red',
        message: err instanceof ApiError ? err.message : t('page.fileFailed'),
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Paper withBorder p="lg" radius="md">
      <Stack align="center" gap="sm" ta="center">
        {repeat && (
          <Alert color="yellow" title={t('page.fileRepeatTitle')} ta="left" w="100%">
            <Stack gap="xs">
              <Text size="sm">{t('page.fileRepeatText', { date: new Date(repeat.importedAt).toLocaleString() })}</Text>
              <Group gap="xs">
                <Button size="xs" color="yellow" onClick={() => upload(repeat.file, true)} loading={busy}>
                  {t('page.fileRepeatAgain')}
                </Button>
                <Button size="xs" variant="default" onClick={() => setRepeat(null)}>
                  {t('page.fileRepeatCancel')}
                </Button>
              </Group>
            </Stack>
          </Alert>
        )}
        <IconFileZip size={40} stroke={1.3} />
        <Text>{t('page.fileTitle')}</Text>
        <Text size="sm" c="dimmed" maw={560}>
          {t('page.fileIntro')}
        </Text>
        <FileButton onChange={upload} accept=".zip,application/zip">
          {(props) => (
            <Button leftSection={<IconUpload size={16} />} loading={busy} {...props}>
              {t('page.fileButton')}
            </Button>
          )}
        </FileButton>
      </Stack>
    </Paper>
  );
}

/**
 * The JMRI tab: one row per JMRI program, each with "from JMRI" on the left and "back to JMRI"
 * on the right.
 */
function JmriTab({ collectionId }: { collectionId: string }) {
  const { t } = useTranslation('import');
  return (
    <Stack gap="lg">
      <Text size="sm" c="dimmed">
        {t('page.jmriIntro')}
      </Text>
      <Stack gap="xs">
        <Title order={4}>{t('page.decoderPro')}</Title>
        <SimpleGrid cols={{ base: 1, sm: 2 }}>
          <JmriRosterImport collectionId={collectionId} />
          <JmriRosterExport collectionId={collectionId} />
        </SimpleGrid>
      </Stack>
      <Stack gap="xs">
        <Title order={4}>{t('page.operationsPro')}</Title>
        <SimpleGrid cols={{ base: 1, sm: 2 }}>
          <JmriOpsImport collectionId={collectionId} />
          <JmriOpsExport collectionId={collectionId} />
        </SimpleGrid>
      </Stack>
    </Stack>
  );
}
