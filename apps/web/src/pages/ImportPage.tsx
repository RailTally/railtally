// Spreadsheet import (roadmap 1.27–1.28): upload → pick the table → say what each column
// is → preview (with the list entries it would add, each swappable for an existing one) →
// import. Every import can be undone in one click from the history below.

import {
  Alert,
  Badge,
  Button,
  FileButton,
  Group,
  Loader,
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
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { type CellValue, headerFingerprint, IMPORT_FIELDS, type ImportField, suggestFields } from '@railtally/shared';
import { IconFileSpreadsheet, IconUpload } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router';
import { ImportUpdatePreview, type UpdatePlan } from '../components/ImportUpdatePreview.tsx';
import { JmriRosterExport } from '../components/JmriRosterExport.tsx';
import { JmriRosterImport } from '../components/JmriRosterImport.tsx';
import { RefEntryModal } from '../components/RefEntryModal.tsx';
import { ApiError, api, apiUpload, inCollection } from '../lib/api.ts';
import { categoryOptions } from '../lib/labels.ts';
import { formatMoney } from '../lib/money.ts';
import { type Category, useReferenceList, useSettings } from '../lib/queries.ts';
import { LIST_GROUPS } from './ListsPage.tsx';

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
  saveAs?: string | null;
}

/** A list entry a planned row points at: an existing one, or one the import will add. */
type RefPick = { id: string } | { new: string } | null;

interface Plan {
  currency: string;
  counts: { rows: number; skipped: number; items: number; newProducts: number; orders: number };
  totalCostMinor: number;
  newReferences: { kind: string; name: string; raw: string; field: ImportField }[];
  guessedReferences: { kind: string; raw: string; field: ImportField; id: string; name: string }[];
  rows: {
    row: number;
    skip: string | null;
    productName: string;
    manufacturer: RefPick;
    carType: RefPick;
    roadName: RefPick;
    catalogNumber: string | null;
    productLine: string | null;
    roadNumber: string | null;
    status: string;
    costMinor: number | null;
    notes: string | null;
    warnings: string[];
  }[];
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
  if (/rolling|car|freight/.test(n)) return 'rolling_stock';
  return 'rolling_stock';
}

const FIELD_OPTIONS = (Object.entries(IMPORT_FIELDS) as [ImportField, { label: string }][]).map(([value, f]) => ({
  value,
  label: f.label,
}));

export function ImportPage() {
  const { collectionId = '' } = useParams();
  const queryClient = useQueryClient();
  const [step, setStep] = useState(0);
  const [file, setFile] = useState<UploadedFile | null>(null);
  const [sheetIndex, setSheetIndex] = useState<number | null>(null);
  const [mapping, setMapping] = useState<Mapping | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [updatePlan, setUpdatePlan] = useState<UpdatePlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Batch | null>(null);
  const [created, setCreated] = useState<CreatedRef[]>([]);
  const settings = useSettings(collectionId);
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
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : 'Upload failed.' });
    } finally {
      setBusy(false);
    }
  };

  const runPlan = async (m: Mapping) => {
    setBusy(true);
    try {
      const result = await api<Plan | UpdatePlan>(inCollection(collectionId, '/imports/plan'), {
        method: 'POST',
        body: { fileId: file?.fileId, sheet: sheetIndex, mapping: m },
      });
      if ('mode' in result && result.mode === 'update') {
        setUpdatePlan(result);
        setPlan(null);
      } else {
        setPlan(result as Plan);
        setUpdatePlan(null);
      }
      setStep(3);
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : 'Preview failed.' });
    } finally {
      setBusy(false);
    }
  };

  /** Settles what one cell text means (an entry id or "new") and re-runs the preview. */
  const pickValue = (field: ImportField, raw: string, id: string) => {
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
  const hasCarTypes = plan?.rows.some((r) => r.carType) ?? false;

  const apply = async () => {
    if (!mapping) return;
    setBusy(true);
    try {
      const res = await api<{ batch: Batch; createdReferences?: CreatedRef[] }>(
        inCollection(collectionId, '/imports'),
        {
          method: 'POST',
          body: { fileId: file?.fileId, sheet: sheetIndex, mapping },
        },
      );
      setDone(res.batch);
      setCreated(res.createdReferences ?? []); // an update creates no list entries
      setStep(4);
      await queryClient.invalidateQueries({ queryKey: [collectionId] });
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : 'Import failed.' });
    } finally {
      setBusy(false);
    }
  };

  const undo = async (id: string) => {
    try {
      const r = await api<{ removed: number; keptReferences: string[]; kept?: UndoKept[] }>(
        inCollection(collectionId, `/imports/${id}/undo`),
        { method: 'POST' },
      );
      await queryClient.invalidateQueries({ queryKey: [collectionId] });
      const keptRecords = r.kept?.length ?? 0;
      notifications.show({
        message: `Import undone: ${r.removed} records ${r.keptReferences === undefined || r.keptReferences.length === 0 ? 'changed back or moved to the trash' : 'moved to the trash'}${keptRecords ? `; ${keptRecords} kept because you've used them since` : ''}${r.keptReferences?.length ? `; ${r.keptReferences.length} list entries kept because other things use them` : ''}.`,
      });
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : 'Undo failed.' });
    }
  };

  const clearHistory = async () => {
    try {
      const r = await api<{ cleared: number }>(inCollection(collectionId, '/imports/clear-history'), {
        method: 'POST',
      });
      await queryClient.invalidateQueries({ queryKey: [collectionId, 'imports'] });
      notifications.show({ message: `Cleared ${r.cleared} undone import${r.cleared === 1 ? '' : 's'} from the list.` });
    } catch (err) {
      notifications.show({
        color: 'red',
        message: err instanceof ApiError ? err.message : 'Could not clear the list.',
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
    <Stack gap="md" maw={1100} pb="xl">
      <Title order={2}>Import</Title>
      <Stepper
        active={step}
        size="sm"
        allowNextStepsSelect={false}
        onStepClick={(s) => s < step && step < 4 && setStep(s)}
      >
        <Stepper.Step label="File">
          <Paper withBorder p="lg" radius="md">
            <Stack align="center" gap="sm">
              <IconFileSpreadsheet size={40} stroke={1.3} />
              <Text>Choose an Excel workbook (.xlsx) or a CSV file.</Text>
              <Text size="sm" c="dimmed">
                Nothing is added until you've seen a preview, and every import can be undone.
              </Text>
              <FileButton
                onChange={upload}
                accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              >
                {(props) => (
                  <Button {...props} leftSection={<IconUpload size={16} />} loading={busy}>
                    Choose file
                  </Button>
                )}
              </FileButton>
            </Stack>
          </Paper>
        </Stepper.Step>

        <Stepper.Step label="Table">
          {file && (
            <Stack gap="sm">
              <Group align="flex-end" wrap="wrap">
                <Select
                  label="Sheet"
                  data={file.sheets.map((s) => ({ value: String(s.index), label: `${s.name} (${s.rowCount} rows)` }))}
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
                      label="Header row"
                      min={1}
                      w={110}
                      value={mapping.headerRow}
                      onChange={(v) => {
                        const r = Number(v) || 1;
                        setMapping({ ...mapping, ...detectTable(rows, r, index(mapping.firstColumn)), columns: {} });
                      }}
                    />
                    <TextInput
                      label="From column"
                      w={100}
                      value={mapping.firstColumn}
                      onChange={(e) => {
                        const c = e.currentTarget.value.toUpperCase().replace(/[^A-Z]/g, '');
                        if (c)
                          setMapping({ ...mapping, ...detectTable(rows, mapping.headerRow, index(c)), columns: {} });
                      }}
                    />
                    <TextInput
                      label="To column"
                      w={100}
                      value={mapping.lastColumn}
                      onChange={(e) => {
                        const c = e.currentTarget.value.toUpperCase().replace(/[^A-Z]/g, '');
                        if (c) setMapping({ ...mapping, lastColumn: c, columns: {} });
                      }}
                    />
                    <Select
                      label="Items are"
                      data={categoryOptions()}
                      value={mapping.defaults.category}
                      onChange={(v) =>
                        v && setMapping({ ...mapping, defaults: { ...mapping.defaults, category: v as Category } })
                      }
                      allowDeselect={false}
                      w={160}
                    />
                    <Select
                      label="Status"
                      data={[
                        { value: 'owned', label: 'Owned' },
                        { value: 'preordered', label: 'Preordered' },
                        { value: 'wishlist', label: 'Wishlist' },
                        { value: 'draft', label: 'Draft' },
                      ]}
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
                      label="Scale"
                      description="For rows without a Scale column"
                      placeholder="None"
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
                The highlighted block is what will be imported. Sheets with two tables side by side (like a preorder
                list next to the main list) are imported one block at a time: change the header row and columns to pick
                the other one.
              </Text>
              {grid.isPending ? <Loader /> : mapping && <Grid rows={rows} mapping={mapping} />}
              <Group justify="space-between">
                <Button variant="default" onClick={reset}>
                  Start over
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
                  Next: columns
                </Button>
              </Group>
            </Stack>
          )}
        </Stepper.Step>

        <Stepper.Step label="Columns">
          {mapping && (
            <Stack gap="sm">
              <SegmentedControl
                value={mapping.mode ?? 'create'}
                onChange={(v) => setMapping({ ...mapping, mode: v as 'create' | 'update' })}
                data={[
                  { value: 'create', label: 'Add new items' },
                  { value: 'update', label: 'Update existing items' },
                ]}
                style={{ alignSelf: 'flex-start' }}
              />
              {mapping.mode === 'update' && (
                <Text size="sm" c="dimmed">
                  For a sheet exported from RailTally (Items → Export CSV): rows are matched to your items by the
                  RailTally ID column, and only filled-in cells change. Nothing new is added.
                </Text>
              )}
              {matchingSaved && (
                <Alert color="brass">
                  <Group justify="space-between">
                    <Text size="sm">You've imported this layout before as "{matchingSaved.name}".</Text>
                    <Button
                      size="xs"
                      variant="light"
                      onClick={() => setMapping({ ...matchingSaved.config, saveAs: null })}
                    >
                      Use those settings
                    </Button>
                  </Group>
                </Alert>
              )}
              <Table>
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th w={60}>Column</Table.Th>
                    <Table.Th>Header</Table.Th>
                    <Table.Th>Examples</Table.Th>
                    <Table.Th w={260}>Import as</Table.Th>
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
                              typeof s === 'number' && !Number.isInteger(s) ? String(Number(s.toFixed(4))) : String(s),
                            )
                            .join(' · ')}
                        </Text>
                      </Table.Td>
                      <Table.Td>
                        <Select
                          size="xs"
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
                Tip: for cost, pick the column that already includes shipping and tax (often "Extended Cost"). Catalog
                numbers like "Master 40004747" are split into product line + number automatically.
              </Text>
              <Group justify="space-between">
                <Button variant="default" onClick={() => setStep(1)}>
                  Back
                </Button>
                <Button onClick={() => runPlan(mapping)} loading={busy}>
                  Preview
                </Button>
              </Group>
            </Stack>
          )}
        </Stepper.Step>

        <Stepper.Step label="Preview">
          {updatePlan && mapping && (
            <Stack gap="sm">
              <ImportUpdatePreview plan={updatePlan} />
              <Group justify="space-between">
                <Button variant="default" onClick={() => setStep(2)}>
                  Back
                </Button>
                <Button onClick={apply} loading={busy} disabled={updatePlan.counts.changed === 0}>
                  Update {updatePlan.counts.changed} item{updatePlan.counts.changed === 1 ? '' : 's'}
                </Button>
              </Group>
            </Stack>
          )}
          {plan && mapping && (
            <Stack gap="sm">
              <SimpleGrid cols={{ base: 2, sm: 5 }}>
                <Stat label="Items" value={plan.counts.items} />
                <Stat label="New catalog entries" value={plan.counts.newProducts} />
                <Stat label="Orders" value={plan.counts.orders} />
                <Stat label="Skipped rows" value={plan.counts.skipped} />
                <Stat label="Total cost" value={formatMoney(plan.totalCostMinor, plan.currency)} />
              </SimpleGrid>
              {plan.guessedReferences.length > 0 && (
                <Paper withBorder p="sm" radius="md">
                  <Text fw={500} size="sm" mb={4}>
                    Best guesses to check ({plan.guessedReferences.length})
                  </Text>
                  <Text size="xs" c="dimmed" mb="xs">
                    These didn't match a list entry exactly, so RailTally picked the closest one. Change any that are
                    wrong. The full text is still used as the item's name.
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
                    New list entries ({plan.newReferences.length})
                  </Text>
                  <Text size="xs" c="dimmed" mb="xs">
                    These aren't in your lists yet. Keep "Add new", or pick the existing entry they mean (for example a
                    different spelling).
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
              <ScrollArea h={360} type="auto">
                <Table stickyHeader>
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>Row</Table.Th>
                      <Table.Th>Manufacturer</Table.Th>
                      <Table.Th>Model</Table.Th>
                      {hasCarTypes && <Table.Th>Car type</Table.Th>}
                      <Table.Th>Product line</Table.Th>
                      <Table.Th>Catalog #</Table.Th>
                      <Table.Th>Road name</Table.Th>
                      <Table.Th>Road #</Table.Th>
                      <Table.Th>Cost</Table.Th>
                      <Table.Th>Notes</Table.Th>
                      <Table.Th>Warnings</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {plan.rows.map((r) => (
                      <Table.Tr key={r.row} style={{ opacity: r.skip ? 0.5 : 1 }}>
                        <Table.Td>{r.row}</Table.Td>
                        <Table.Td>{refName(r.manufacturer, makers.data)}</Table.Td>
                        <Table.Td>{r.productName}</Table.Td>
                        {hasCarTypes && <Table.Td>{refName(r.carType, carTypes.data)}</Table.Td>}
                        <Table.Td>{r.productLine}</Table.Td>
                        <Table.Td>{r.catalogNumber}</Table.Td>
                        <Table.Td>{refName(r.roadName, roads.data)}</Table.Td>
                        <Table.Td>{r.roadNumber}</Table.Td>
                        <Table.Td>{r.costMinor === null ? '—' : formatMoney(r.costMinor, plan.currency)}</Table.Td>
                        <Table.Td>
                          <Text size="xs" lineClamp={2}>
                            {r.notes}
                          </Text>
                        </Table.Td>
                        <Table.Td>
                          {r.skip && (
                            <Badge size="xs" color="gray">
                              Skipped
                            </Badge>
                          )}
                          <Text size="xs" c={r.skip ? 'dimmed' : 'brass.8'}>
                            {r.skip ?? r.warnings.join(' ')}
                          </Text>
                        </Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </ScrollArea>
              <TextInput
                label="Remember these settings as (optional)"
                description="Next time a sheet with the same headers is imported, these settings are offered."
                placeholder="My locomotive sheet"
                value={mapping.saveAs ?? ''}
                onChange={(e) => setMapping({ ...mapping, saveAs: e.currentTarget.value || null })}
                maw={360}
              />
              <Group justify="space-between">
                <Button variant="default" onClick={() => setStep(2)}>
                  Back
                </Button>
                <Button onClick={apply} loading={busy} disabled={plan.counts.items === 0}>
                  Import {plan.counts.items} items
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
                    <Title order={4}>Updated {done.summary.changed ?? 0} items</Title>
                    <Text size="sm">{done.summary.changes ?? 0} values changed. Undo puts the old values back.</Text>
                  </>
                ) : (
                  <>
                    <Title order={4}>Imported {done.summary.items ?? 0} items</Title>
                    <Text size="sm">
                      Total cost {formatMoney(done.summary.totalCostMinor ?? 0, done.summary.currency ?? 'USD')}. Each
                      item remembers the spreadsheet row it came from.
                    </Text>
                  </>
                )}
                {created.length > 0 && <NewEntries collectionId={collectionId} entries={created} />}
                <Group>
                  <Button component={Link} to={`/c/${collectionId}/items`}>
                    See items
                  </Button>
                  <Button variant="default" onClick={reset}>
                    Import another sheet
                  </Button>
                  <Button variant="subtle" color="red" onClick={() => setConfirmUndo(done)}>
                    Undo this import
                  </Button>
                </Group>
              </Stack>
            </Paper>
          )}
        </Stepper.Completed>
      </Stepper>

      {confirmUndo && (
        <Modal opened onClose={() => setConfirmUndo(null)} title="Undo this import?">
          <Stack>
            <Text size="sm">
              {confirmUndo.summary.mode === 'update'
                ? `The ${confirmUndo.summary.changed ?? 0} items this update changed get their old values back.`
                : confirmUndo.summary.mode === 'jmri_roster'
                  ? `The ${confirmUndo.summary.update ?? 0} locos this roster updated get their old DCC details back, and the ${confirmUndo.summary.create ?? 0} it added go to the trash, with any makers, road names and catalog entries it added. Anything you've used since stays (listed below).`
                  : `The ${confirmUndo.summary.items ?? 0} items from "${confirmUndo.summary.sheet}" go to the trash, with the catalog entries, orders and new list entries this import added. Anything you've used since stays (listed below), and so do list entries other things use.`}
            </Text>
            {confirmUndo.summary.mode !== 'update' && (
              <UndoKeptList collectionId={collectionId} batchId={confirmUndo.id} />
            )}
            <Group justify="flex-end">
              <Button variant="default" onClick={() => setConfirmUndo(null)}>
                Keep it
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
                Undo import
              </Button>
            </Group>
          </Stack>
        </Modal>
      )}

      {step === 0 && <JmriRosterImport collectionId={collectionId} />}

      {step === 0 && <JmriRosterExport collectionId={collectionId} />}

      {step === 0 && <ItemsFileImport collectionId={collectionId} />}

      {step === 0 && (history.data ?? []).length > 0 && (
        <Paper withBorder p="md" radius="md">
          <Group justify="space-between" mb="xs">
            <Title order={5}>Past imports</Title>
            {undoneCount > 0 && (
              <Button size="xs" variant="subtle" color="gray" onClick={clearHistory}>
                Clear undone imports ({undoneCount})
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
                        ? `JMRI roster · ${b.sourceFilename ?? 'roster.xml'}`
                        : `${b.sourceFilename ?? 'Spreadsheet'} · ${b.summary.sheet}`}
                    </Text>
                    <Text size="xs" c="dimmed">
                      {new Date(b.createdAt).toLocaleString()} ·{' '}
                      {b.summary.mode === 'update'
                        ? `updated ${b.summary.changed ?? 0} items`
                        : b.summary.mode === 'jmri_roster'
                          ? `${b.summary.update ?? 0} locos updated, ${b.summary.create ?? 0} added`
                          : `${b.summary.items ?? 0} items`}
                    </Text>
                  </Table.Td>
                  <Table.Td>
                    <Badge variant="light" color={b.status === 'applied' ? 'rtgreen' : 'gray'}>
                      {b.status === 'applied' ? 'Imported' : 'Undone'}
                    </Badge>
                  </Table.Td>
                  <Table.Td w={90}>
                    {b.status === 'applied' && (
                      <Button size="xs" variant="subtle" color="red" onClick={() => setConfirmUndo(b)}>
                        Undo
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

const KIND_ONE = new Map(LIST_GROUPS.flatMap((g) => g.kinds.map((k) => [k.kind, k.one] as const)));

/**
 * The list entries this import added, with only a name. Offer to fill in the rest now
 * (a road name's kind and reporting mark, a maker's categories…) instead of hunting for
 * them in Lists later.
 */
function NewEntries({ collectionId, entries }: { collectionId: string; entries: CreatedRef[] }) {
  const [editing, setEditing] = useState<CreatedRef | null>(null);
  // Road names first: they are the ones that almost always need a kind or reporting mark.
  const sorted = [...entries].sort((a, b) => Number(b.kind === 'road_name') - Number(a.kind === 'road_name'));
  return (
    <Paper withBorder p="md" radius="md">
      <Stack gap="xs">
        <div>
          <Text fw={600}>New list entries ({entries.length})</Text>
          <Text size="sm" c="dimmed">
            These were added with just a name. Fill in the details now, or later under Lists.
          </Text>
        </div>
        {sorted.map((e) => (
          <Group key={e.id} justify="space-between" wrap="nowrap">
            <Text size="sm">
              <Text span c="dimmed" size="sm">
                {KIND_ONE.get(e.kind) ?? e.kind}:
              </Text>{' '}
              {e.name}
            </Text>
            <Button size="xs" variant="light" onClick={() => setEditing(e)}>
              Edit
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
      kindLabel={KIND_ONE.get(entry.kind) ?? 'Entry'}
      entry={row}
      onClose={onClose}
    />
  );
}

/** Display name for a planned row's list entry ("(new)" marks one the import will add). */
function refName(pick: RefPick, rows: { id: string; name: string }[] | undefined): string {
  if (!pick) return '';
  if ('new' in pick) return `${pick.new} (new)`;
  return rows?.find((r) => r.id === pick.id)?.name ?? '';
}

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
  const list = useReferenceList(collectionId, entry.kind);
  return (
    <Group gap="xs" wrap="nowrap">
      <Text size="sm" style={{ flex: 1 }} lineClamp={2} title={entry.name}>
        <Text span c="dimmed" size="xs">
          {entry.kind.replace('_', ' ')}:{' '}
        </Text>
        {entry.name}
      </Text>
      <Select
        size="xs"
        w={200}
        searchable
        data={[{ value: 'new', label: 'Add new' }, ...(list.data ?? []).map((r) => ({ value: r.id, label: r.name }))]}
        value={picked ?? 'new'}
        onChange={(v) => v && v !== (picked ?? 'new') && onPick(v)}
        allowDeselect={false}
      />
    </Group>
  );
}

interface UndoKept {
  type: 'item' | 'order' | 'product';
  id: string;
  name: string | null;
  reason: string;
}

const KEPT_TYPE: Record<UndoKept['type'], string> = { item: 'Item', order: 'Order', product: 'Catalog entry' };

/** What undo will leave in place because it was used since the import, and why. */
function UndoKeptList({ collectionId, batchId }: { collectionId: string; batchId: string }) {
  const preview = useQuery({
    queryKey: [collectionId, 'imports', batchId, 'undo-preview'],
    queryFn: () => api<{ kept: UndoKept[] }>(inCollection(collectionId, `/imports/${batchId}/undo-preview`)),
  });
  if (preview.isPending) return <Loader size="sm" />;
  const kept = preview.data?.kept ?? [];
  if (kept.length === 0) {
    return (
      <Text size="sm" c="dimmed">
        Nothing from this import has been used since, so all of it goes.
      </Text>
    );
  }
  return (
    <Alert color="blue" variant="light" title={`${kept.length} will stay`}>
      <Stack gap={4}>
        {kept.map((k) => (
          <Text size="sm" key={`${k.type}:${k.id}`}>
            {KEPT_TYPE[k.type]} <b>{k.name ?? '(no name)'}</b>: {k.reason}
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
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const upload = async (file: File | null) => {
    if (!file) return;
    setBusy(true);
    try {
      const form = new FormData();
      form.set('file', file);
      const r = await apiUpload<{ itemIds: string[]; createdReferences: number; photos: number }>(
        inCollection(collectionId, '/items/transfer-import'),
        form,
      );
      await queryClient.invalidateQueries({ queryKey: [collectionId] });
      notifications.show({
        message: `${r.itemIds.length} item${r.itemIds.length === 1 ? '' : 's'} added${
          r.photos ? ` with ${r.photos} photo${r.photos === 1 ? '' : 's'}` : ''
        }${r.createdReferences ? `; ${r.createdReferences} list entries added` : ''}.`,
      });
    } catch (err) {
      notifications.show({
        color: 'red',
        message: err instanceof ApiError ? err.message : 'Could not import that file.',
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Paper withBorder p="md" radius="md">
      <Group justify="space-between" wrap="nowrap">
        <div>
          <Title order={5}>Items from another RailTally</Title>
          <Text size="sm" c="dimmed">
            A file someone made with Move or give away → As a file. The items are added here with their photos and
            details; makers, road names and other list entries are matched by name.
          </Text>
        </div>
        <FileButton onChange={upload} accept=".zip,application/zip">
          {(props) => (
            <Button variant="light" loading={busy} {...props}>
              Import a file
            </Button>
          )}
        </FileButton>
      </Group>
    </Paper>
  );
}
