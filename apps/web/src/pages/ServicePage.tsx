// The Service page (service log SV3; data-model §5): what is due across the collection, and the
// jobs themselves. A job is the person's own named task counted in months ("Clean wheels and
// pickups, every 6 months") that covers the owned models of one category, optionally only those
// with one tag. What is due is worked out by the server from the records; nothing here stores it.

import {
  Anchor,
  Badge,
  Button,
  Checkbox,
  Group,
  Menu,
  Modal,
  NumberInput,
  Paper,
  SegmentedControl,
  Select,
  Stack,
  Switch,
  Table,
  Text,
  Textarea,
  TextInput,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { CATEGORIES } from '@railtally/shared';
import { IconDots, IconPlus } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { ConfirmModal } from '../components/ConfirmModal.tsx';
import { DayInput, InputGuard, type Money, MoneyInput, useInputGuard } from '../components/inputs.tsx';
import { LoadError } from '../components/LoadError.tsx';
import { Loading } from '../components/Loading.tsx';
import { ApiError, api, inCollection } from '../lib/api.ts';
import { useCollections } from '../lib/auth.ts';
import { CATEGORY_PLURALS } from '../lib/labels.ts';
import { usePageTitle } from '../lib/page-title.ts';
import { type Category, useReferenceList, useSettings } from '../lib/queries.ts';
import {
  dueText,
  refreshService,
  type ServiceDueRow,
  type ServiceJob,
  type ServiceOverview,
  serviceDate,
  serviceKey,
  TIMING_COLORS,
} from '../lib/service.ts';
import { roadLabel } from './ItemsPage.tsx';

const rowKey = (r: Pick<ServiceDueRow, 'itemId' | 'jobId'>) => `${r.itemId}|${r.jobId}`;

export function ServicePage() {
  const { collectionId = '' } = useParams();
  const { t } = useTranslation('service');
  usePageTitle(t('title'));
  const queryClient = useQueryClient();
  const role = useCollections(true).data?.find((c) => c.id === collectionId)?.role;
  const canEdit = role !== undefined && role !== 'viewer';
  const [tab, setTab] = useState<'due' | 'jobs'>('due');
  const currency = useSettings(collectionId).data?.collection.baseCurrency ?? 'USD';
  const overview = useQuery({
    queryKey: serviceKey(collectionId),
    queryFn: () => api<ServiceOverview>(inCollection(collectionId, '/service')),
  });
  if (overview.isPending) return <Loading />;
  if (overview.isError) return <LoadError error={overview.error} retry={() => overview.refetch()} />;
  const { today, jobs } = overview.data;
  const totals = {
    overdue: jobs.reduce((n, j) => n + j.overdue, 0),
    soon: jobs.reduce((n, j) => n + j.soon, 0),
  };

  return (
    <Stack>
      <div>
        <Title order={2}>{t('title')}</Title>
        <Text size="sm" c="dimmed" maw={640}>
          {t('intro')}
        </Text>
        {(totals.overdue > 0 || totals.soon > 0) && (
          <Group gap="xs" mt={6}>
            {totals.overdue > 0 && (
              <Badge color="red" variant="light">
                {t('due.overdue', { count: totals.overdue })}
              </Badge>
            )}
            {totals.soon > 0 && (
              <Badge color="orange" variant="light">
                {t('due.soon', { count: totals.soon })}
              </Badge>
            )}
          </Group>
        )}
      </div>
      <SegmentedControl
        value={tab}
        onChange={(v) => setTab(v as 'due' | 'jobs')}
        data={[
          { value: 'due', label: t('tabs.due') },
          { value: 'jobs', label: t('tabs.jobs') },
        ]}
        style={{ alignSelf: 'flex-start' }}
      />
      {tab === 'due' ? (
        <DueTab
          collectionId={collectionId}
          jobs={jobs}
          attention={overview.data.due}
          today={today}
          currency={currency}
          canEdit={canEdit}
          onGoJobs={() => setTab('jobs')}
          onChanged={() => refreshService(queryClient, collectionId)}
        />
      ) : (
        <JobsTab
          collectionId={collectionId}
          jobs={jobs}
          today={today}
          canEdit={canEdit}
          onChanged={() => refreshService(queryClient, collectionId)}
        />
      )}
    </Stack>
  );
}

// --- Due ------------------------------------------------------------------------------

function DueTab({
  collectionId,
  jobs,
  attention,
  today,
  currency,
  canEdit,
  onGoJobs,
  onChanged,
}: {
  collectionId: string;
  jobs: ServiceJob[];
  attention: ServiceDueRow[];
  today: string;
  currency: string;
  canEdit: boolean;
  onGoJobs: () => void;
  onChanged: () => Promise<unknown>;
}) {
  const { t } = useTranslation('service');
  const [all, setAll] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [bulk, setBulk] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const everything = useQuery({
    queryKey: [...serviceKey(collectionId), 'due', 'all'],
    queryFn: () => api<{ due: ServiceDueRow[] }>(inCollection(collectionId, '/service/due?all=1')),
    enabled: all,
  });
  const source = all ? (everything.data?.due ?? []) : attention;
  const rows = jobId ? source.filter((r) => r.jobId === jobId) : source;

  async function doneToday(r: ServiceDueRow) {
    setBusy(rowKey(r));
    try {
      await api(inCollection(collectionId, '/service/records'), {
        method: 'POST',
        body: { itemIds: [r.itemId], jobId: r.jobId },
      });
      await onChanged();
      notifications.show({ message: t('due.done') });
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('due.failed') });
    } finally {
      setBusy(null);
    }
  }

  if (jobs.length === 0) {
    return (
      <Paper withBorder p="md" radius="md">
        <Stack gap="xs" align="flex-start">
          <Text size="sm">{t('due.noJobs')}</Text>
          <Button variant="default" size="xs" onClick={onGoJobs}>
            {t('tabs.jobs')}
          </Button>
        </Stack>
      </Paper>
    );
  }

  const shownKeys = rows.map(rowKey);
  const chosen = rows.filter((r) => picked.has(rowKey(r)));
  const allPicked = shownKeys.length > 0 && shownKeys.every((k) => picked.has(k));
  return (
    <Stack gap="sm">
      <Group gap="md" align="flex-end">
        <Select
          label={t('due.job')}
          data={jobs.map((j) => ({ value: j.id, label: j.name }))}
          value={jobId}
          onChange={setJobId}
          placeholder={t('due.allJobs')}
          clearable
          w={260}
        />
        <Switch label={t('due.all')} checked={all} onChange={(e) => setAll(e.currentTarget.checked)} pb={6} />
        {canEdit && chosen.length > 0 && (
          <Button variant="light" onClick={() => setBulk(true)}>
            {t('due.markSelected', { count: chosen.length })}
          </Button>
        )}
      </Group>
      {all && everything.isPending ? (
        <Loading />
      ) : rows.length === 0 ? (
        <Text size="sm" c="dimmed">
          {t('due.none')}
        </Text>
      ) : (
        <Table.ScrollContainer minWidth={560}>
          <Table verticalSpacing="xs" highlightOnHover>
            <Table.Thead>
              <Table.Tr>
                {canEdit && (
                  <Table.Th w={36}>
                    <Checkbox
                      aria-label={t('due.selectAll')}
                      checked={allPicked}
                      indeterminate={!allPicked && chosen.length > 0}
                      onChange={(e) => setPicked(e.currentTarget.checked ? new Set(shownKeys) : new Set())}
                    />
                  </Table.Th>
                )}
                <Table.Th>{t('due.item')}</Table.Th>
                <Table.Th>{t('due.job')}</Table.Th>
                <Table.Th>{t('due.dueOn')}</Table.Th>
                <Table.Th>{t('due.lastDone')}</Table.Th>
                {canEdit && <Table.Th w={1} />}
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {rows.map((r) => {
                const name =
                  r.displayName ?? roadLabel({ reportingMark: null, roadName: r.roadName, roadNumber: r.roadNumber });
                return (
                  <Table.Tr key={rowKey(r)}>
                    {canEdit && (
                      <Table.Td>
                        <Checkbox
                          aria-label={t('due.select', { name })}
                          checked={picked.has(rowKey(r))}
                          onChange={(e) => {
                            const next = new Set(picked);
                            if (e.currentTarget.checked) next.add(rowKey(r));
                            else next.delete(rowKey(r));
                            setPicked(next);
                          }}
                        />
                      </Table.Td>
                    )}
                    <Table.Td>
                      <Anchor component={Link} to={`/c/${collectionId}/items/${r.itemId}`} size="sm">
                        {name}
                      </Anchor>
                      {r.roadName && r.displayName && (
                        <Text size="xs" c="dimmed">
                          {[r.roadName, r.roadNumber].filter(Boolean).join(' ')}
                        </Text>
                      )}
                    </Table.Td>
                    <Table.Td>
                      <Text size="sm">{r.jobName}</Text>
                    </Table.Td>
                    <Table.Td>
                      <Badge variant="light" color={TIMING_COLORS[r.timing]}>
                        {serviceDate(r.dueOn)}
                      </Badge>
                      {r.timing !== 'later' && (
                        <Text size="xs" c={TIMING_COLORS[r.timing]}>
                          {dueText(r.daysUntil)}
                        </Text>
                      )}
                    </Table.Td>
                    <Table.Td>
                      <Text size="sm" c="dimmed">
                        {r.lastDoneOn ? serviceDate(r.lastDoneOn) : t('due.never')}
                      </Text>
                    </Table.Td>
                    {canEdit && (
                      <Table.Td>
                        <Button
                          size="compact-sm"
                          variant="default"
                          loading={busy === rowKey(r)}
                          onClick={() => doneToday(r)}
                        >
                          {t('due.markDone')}
                        </Button>
                      </Table.Td>
                    )}
                  </Table.Tr>
                );
              })}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}
      {bulk && (
        <BulkDoneModal
          collectionId={collectionId}
          rows={chosen}
          today={today}
          currency={currency}
          onClose={() => setBulk(false)}
          onDone={async () => {
            setPicked(new Set());
            await onChanged();
          }}
        />
      )}
    </Stack>
  );
}

/** A total split into `n` whole amounts that add back up to it. */
const evenShares = (total: number, n: number) =>
  Array.from({ length: n }, (_, i) => Math.floor(total / n) + (i < total % n ? 1 : 0));

/** Marks the picked rows done on one day. One call per job (a record belongs to one job). */
function BulkDoneModal({
  collectionId,
  rows,
  today,
  currency,
  onClose,
  onDone,
}: {
  collectionId: string;
  rows: ServiceDueRow[];
  today: string;
  currency: string;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const { t } = useTranslation(['service', 'common']);
  const guard = useInputGuard();
  const [doneOn, setDoneOn] = useState(today);
  const [busy, setBusy] = useState(false);
  const [by, setBy] = useState<'self' | 'third_party'>('self');
  const [byName, setByName] = useState('');
  const [cost, setCost] = useState<Money | null>(null);
  const other = by === 'third_party';
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(doneOn) && (!other || byName.trim() !== '');
  return (
    <InputGuard value={guard}>
      <Modal opened onClose={onClose} title={t('due.bulkTitle', { count: rows.length })}>
        <Stack>
          <Text size="sm">{t('due.bulkBody')}</Text>
          <DayInput label={t('due.when')} value={doneOn} onChange={setDoneOn} />
          <Select
            label={t('card.who')}
            allowDeselect={false}
            data={[
              { value: 'self', label: t('card.whoSelf') },
              { value: 'third_party', label: t('card.whoThird') },
            ]}
            value={by}
            onChange={(v) => setBy(v === 'third_party' ? v : 'self')}
          />
          {other && (
            <>
              <TextInput
                label={t('card.whoName')}
                value={byName}
                maxLength={200}
                onChange={(e) => setByName(e.currentTarget.value)}
              />
              <MoneyInput
                label={t('due.cost')}
                description={t('due.costHint')}
                currency={currency}
                value={cost}
                onChange={setCost}
              />
            </>
          )}
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              {t('common:cancel')}
            </Button>
            <Button
              loading={busy}
              disabled={!valid}
              onClick={async () => {
                if (guard.blocked()) return;
                setBusy(true);
                try {
                  const byJob = new Map<string, string[]>();
                  for (const r of rows) byJob.set(r.jobId, [...(byJob.get(r.jobId) ?? []), r.itemId]);
                  // One bill for everything picked: split evenly over the rows, then each
                  // job's call carries what its rows add up to.
                  const share = other && cost ? evenShares(cost.amountMinor, rows.length) : null;
                  let at = 0;
                  for (const [jobId, itemIds] of byJob) {
                    const amountMinor = share?.slice(at, at + itemIds.length).reduce((a, b) => a + b, 0);
                    at += itemIds.length;
                    await api(inCollection(collectionId, '/service/records'), {
                      method: 'POST',
                      body: {
                        itemIds,
                        jobId,
                        doneOn,
                        ...(other ? { performedBy: by, performedByName: byName.trim() } : {}),
                        ...(share && cost ? { cost: { amountMinor, currency: cost.currency } } : {}),
                      },
                    });
                  }
                  await onDone();
                  notifications.show({ message: t('due.doneMany', { count: rows.length }) });
                  onClose();
                } catch (err) {
                  notifications.show({
                    color: 'red',
                    message: err instanceof ApiError ? err.message : t('due.failed'),
                  });
                  await onDone(); // some jobs may have gone through
                  onClose();
                } finally {
                  setBusy(false);
                }
              }}
            >
              {t('due.markSelected', { count: rows.length })}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </InputGuard>
  );
}

// --- Jobs -----------------------------------------------------------------------------

function JobsTab({
  collectionId,
  jobs,
  today,
  canEdit,
  onChanged,
}: {
  collectionId: string;
  jobs: ServiceJob[];
  today: string;
  canEdit: boolean;
  onChanged: () => Promise<unknown>;
}) {
  const { t } = useTranslation('service');
  const tags = useReferenceList(collectionId, 'tag');
  const [form, setForm] = useState<{ job: ServiceJob | null } | null>(null);
  const [removing, setRemoving] = useState<ServiceJob | null>(null);
  const [busy, setBusy] = useState(false);
  const tagName = (id: string | null) => tags.data?.find((x) => x.id === id)?.name ?? '';

  async function addStarter() {
    setBusy(true);
    try {
      const res = await api<{ jobs: ServiceJob[] }>(inCollection(collectionId, '/service/jobs/starter'), {
        method: 'POST',
        body: {},
      });
      await onChanged();
      notifications.show({
        message: res.jobs.length > 0 ? t('jobs.starterAdded', { count: res.jobs.length }) : t('jobs.starterNone'),
      });
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('jobs.failed') });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Stack gap="sm">
      {canEdit && (
        <Group gap="xs">
          <Button leftSection={<IconPlus size={16} />} onClick={() => setForm({ job: null })}>
            {t('jobs.add')}
          </Button>
          <Button variant="default" loading={busy} onClick={addStarter}>
            {t('jobs.starter')}
          </Button>
        </Group>
      )}
      {jobs.length === 0 ? (
        <Text size="sm" c="dimmed">
          {t('jobs.none')}
        </Text>
      ) : (
        jobs.map((job) => (
          <Paper key={job.id} withBorder p="sm" radius="md">
            <Group justify="space-between" wrap="nowrap" align="flex-start">
              <div style={{ minWidth: 0 }}>
                <Text fw={500}>{job.name}</Text>
                <Text size="sm" c="dimmed">
                  {t('jobs.every', { count: job.intervalMonths })} ·{' '}
                  {job.tagId
                    ? t('jobs.coversTag', {
                        category: CATEGORY_PLURALS[job.category].toLocaleLowerCase(),
                        tag: tagName(job.tagId),
                      })
                    : t('jobs.covers', { category: CATEGORY_PLURALS[job.category].toLocaleLowerCase() })}
                  {job.excludeTagId && `, ${t('jobs.without', { tag: tagName(job.excludeTagId) })}`}
                </Text>
                <Group gap="xs" mt={4}>
                  <Text size="xs" c="dimmed">
                    {t('jobs.counts', { count: job.itemCount })}
                  </Text>
                  {job.overdue > 0 && (
                    <Badge color="red" variant="light" size="sm">
                      {t('due.overdue', { count: job.overdue })}
                    </Badge>
                  )}
                  {job.soon > 0 && (
                    <Badge color="orange" variant="light" size="sm">
                      {t('due.soon', { count: job.soon })}
                    </Badge>
                  )}
                </Group>
                {job.notes && (
                  <Text size="xs" c="dimmed" mt={4} style={{ whiteSpace: 'pre-wrap' }}>
                    {job.notes}
                  </Text>
                )}
              </div>
              {canEdit && (
                <Menu position="bottom-end" withinPortal>
                  <Menu.Target>
                    <Button variant="subtle" color="gray" size="compact-sm" aria-label={job.name}>
                      <IconDots size={16} />
                    </Button>
                  </Menu.Target>
                  <Menu.Dropdown>
                    <Menu.Item onClick={() => setForm({ job })}>{t('jobs.edit')}</Menu.Item>
                    <Menu.Item color="red" onClick={() => setRemoving(job)}>
                      {t('jobs.remove')}
                    </Menu.Item>
                  </Menu.Dropdown>
                </Menu>
              )}
            </Group>
          </Paper>
        ))
      )}
      {form && (
        <JobModal
          key={form.job?.id ?? 'new'}
          collectionId={collectionId}
          job={form.job}
          today={today}
          onClose={() => setForm(null)}
          onDone={onChanged}
        />
      )}
      <ConfirmModal
        opened={removing !== null}
        title={t('jobs.removeTitle')}
        body={removing ? t('jobs.removeBody', { name: removing.name }) : ''}
        confirmLabel={t('jobs.remove')}
        onClose={() => setRemoving(null)}
        onConfirm={async () => {
          if (!removing) return;
          try {
            await api(inCollection(collectionId, `/service/jobs/${removing.id}`), { method: 'DELETE' });
            await onChanged();
            notifications.show({ message: t('jobs.removed') });
          } catch (err) {
            notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('jobs.failed') });
          }
          setRemoving(null);
        }}
      />
    </Stack>
  );
}

function JobModal({
  collectionId,
  job,
  today,
  onClose,
  onDone,
}: {
  collectionId: string;
  job: ServiceJob | null;
  today: string;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const { t } = useTranslation(['service', 'common']);
  const guard = useInputGuard();
  const tags = useReferenceList(collectionId, 'tag');
  const [name, setName] = useState(job?.name ?? '');
  const [months, setMonths] = useState<number | string>(job?.intervalMonths ?? 6);
  const [category, setCategory] = useState<Category>(job?.category ?? 'locomotive');
  const [tagId, setTagId] = useState<string | null>(job?.tagId ?? null);
  const [excludeTagId, setExcludeTagId] = useState<string | null>(job?.excludeTagId ?? null);
  const [startsOn, setStartsOn] = useState(job?.startsOn ?? today);
  const [notes, setNotes] = useState(job?.notes ?? '');
  const [busy, setBusy] = useState(false);
  const interval = typeof months === 'number' ? months : Number(months);
  const valid =
    name.trim() !== '' &&
    Number.isInteger(interval) &&
    interval >= 1 &&
    interval <= 240 &&
    /^\d{4}-\d{2}-\d{2}$/.test(startsOn) &&
    (tagId === null || tagId !== excludeTagId);

  async function save() {
    if (guard.blocked() || !valid) return;
    setBusy(true);
    const body = {
      name: name.trim(),
      intervalMonths: interval,
      category,
      // A tag that has since gone to the trash stays as it was unless it is changed here.
      ...(job && tagId === job.tagId ? {} : { tagId }),
      ...(job && excludeTagId === job.excludeTagId ? {} : { excludeTagId }),
      startsOn,
      notes: notes.trim() || null,
    };
    try {
      if (job) {
        await api(inCollection(collectionId, `/service/jobs/${job.id}`), {
          method: 'PATCH',
          body: { version: job.version, ...body },
        });
      } else {
        await api(inCollection(collectionId, '/service/jobs'), { method: 'POST', body });
      }
      await onDone();
      notifications.show({ message: t('jobs.saved') });
      onClose();
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('jobs.failed') });
    } finally {
      setBusy(false);
    }
  }

  return (
    <InputGuard value={guard}>
      <Modal opened onClose={onClose} title={t(job ? 'jobs.formEdit' : 'jobs.formAdd')}>
        <Stack>
          <TextInput
            label={t('jobs.name')}
            value={name}
            maxLength={120}
            data-autofocus
            onChange={(e) => setName(e.currentTarget.value)}
          />
          <NumberInput
            label={t('jobs.interval')}
            value={months}
            min={1}
            max={240}
            allowDecimal={false}
            clampBehavior="strict"
            onChange={setMonths}
          />
          <Select
            label={t('jobs.category')}
            allowDeselect={false}
            data={CATEGORIES.map((c) => ({ value: c, label: CATEGORY_PLURALS[c] }))}
            value={category}
            onChange={(v) => setCategory((v as Category | null) ?? 'locomotive')}
          />
          <Select
            label={t('jobs.tag')}
            placeholder={t('jobs.tagNone')}
            clearable
            searchable
            data={(tags.data ?? []).map((x) => ({ value: x.id, label: x.name }))}
            value={tagId}
            onChange={setTagId}
          />
          <Select
            label={t('jobs.excludeTag')}
            description={t('jobs.excludeHint')}
            placeholder={t('jobs.excludeNone')}
            clearable
            searchable
            data={(tags.data ?? []).map((x) => ({ value: x.id, label: x.name }))}
            value={excludeTagId}
            onChange={setExcludeTagId}
            error={tagId !== null && tagId === excludeTagId ? t('jobs.sameTag') : undefined}
          />
          <DayInput
            label={t('jobs.startsOn')}
            description={t('jobs.startsHint')}
            value={startsOn}
            onChange={setStartsOn}
          />
          <Textarea
            label={t('jobs.notes')}
            value={notes}
            autosize
            minRows={2}
            maxLength={2000}
            onChange={(e) => setNotes(e.currentTarget.value)}
          />
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              {t('common:cancel')}
            </Button>
            <Button loading={busy} disabled={!valid} onClick={save}>
              {t('jobs.save')}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </InputGuard>
  );
}
