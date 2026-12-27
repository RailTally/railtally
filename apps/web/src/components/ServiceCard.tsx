// The Service card on an item's page (service log SV2; data-model §5): the jobs that cover the
// model with when each is next due and a one-tap "Done today", the services recorded so far, and
// a way to record or fix one. What is due is worked out by the server; this only shows it.

import {
  ActionIcon,
  Anchor,
  Badge,
  Button,
  Group,
  Menu,
  Modal,
  Select,
  Stack,
  Text,
  Textarea,
  TextInput,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconDots, IconPencil, IconPlus, IconTrash } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { ApiError, api, inCollection } from '../lib/api.ts';
import { todayLocal } from '../lib/dates.ts';
import { formatMoney } from '../lib/money.ts';
import {
  dueText,
  type ItemServiceJob,
  type ItemServiceView,
  itemServiceKey,
  type Performer,
  refreshService,
  type ServiceRecord,
  serviceDate,
  TIMING_COLORS,
} from '../lib/service.ts';
import { ConfirmModal } from './ConfirmModal.tsx';
import { Card } from './Facts.tsx';
import { DayInput, InputGuard, type Money, MoneyInput, useInputGuard } from './inputs.tsx';

const SHOWN = 5;
const OTHER = '__other__';

export function useItemService(collectionId: string, itemId: string) {
  return useQuery({
    queryKey: itemServiceKey(collectionId, itemId),
    queryFn: () => api<ItemServiceView>(inCollection(collectionId, `/items/${itemId}/service`)),
  });
}

export function ServiceCard({
  collectionId,
  itemId,
  canEdit,
  serviceable,
  owned,
  currency,
}: {
  collectionId: string;
  itemId: string;
  /** The person may change things (not a viewer, item not in the trash). */
  canEdit: boolean;
  /** An item that can be serviced: not a pack. */
  serviceable: boolean;
  /** Only an owned model offers "Record a service" when nothing is there yet. */
  owned: boolean;
  /** The collection's currency, for what someone else charged. */
  currency: string;
}) {
  const { t } = useTranslation('service');
  const queryClient = useQueryClient();
  const service = useItemService(collectionId, itemId);
  const [form, setForm] = useState<{ record: ServiceRecord | null } | null>(null);
  const [removing, setRemoving] = useState<ServiceRecord | null>(null);
  const [all, setAll] = useState(false);
  const [busyJob, setBusyJob] = useState<string | null>(null);
  if (!service.data || !serviceable) return null;
  const { jobs, records } = service.data;
  // A model nothing covers and nothing was ever recorded for keeps the page quiet.
  if (jobs.length === 0 && records.length === 0 && !(canEdit && owned)) return null;

  const fail = (err: unknown) =>
    notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('card.failed') });
  const refresh = () => refreshService(queryClient, collectionId);

  async function doneToday(job: ItemServiceJob) {
    setBusyJob(job.jobId);
    try {
      await api(inCollection(collectionId, '/service/records'), {
        method: 'POST',
        body: { itemIds: [itemId], jobId: job.jobId },
      });
      await refresh();
      notifications.show({ message: t('card.recorded') });
    } catch (err) {
      fail(err);
    } finally {
      setBusyJob(null);
    }
  }

  async function skip(job: ItemServiceJob, skipped: boolean) {
    try {
      await api(inCollection(collectionId, `/service/jobs/${job.jobId}/skips/${itemId}`), {
        method: 'PUT',
        body: { skipped },
      });
      await refresh();
    } catch (err) {
      fail(err);
    }
  }

  const shown = all ? records : records.slice(0, SHOWN);
  return (
    <Card
      title={t('card.title')}
      action={
        canEdit && (owned || records.length > 0) ? (
          <Button
            size="compact-sm"
            variant="default"
            leftSection={<IconPlus size={14} />}
            onClick={() => setForm({ record: null })}
          >
            {t('card.record')}
          </Button>
        ) : undefined
      }
    >
      {jobs.length === 0 && (
        <Text size="sm" c="dimmed">
          {t('card.noJobs')}{' '}
          <Anchor component={Link} to={`/c/${collectionId}/service`} size="sm">
            {t('card.manageJobs')}
          </Anchor>
        </Text>
      )}
      {jobs.map((job) => (
        <Group key={job.jobId} justify="space-between" wrap="nowrap" align="flex-start" gap="xs">
          <div style={{ minWidth: 0 }}>
            <Text size="sm" fw={500} c={job.skipped ? 'dimmed' : undefined}>
              {job.jobName}
            </Text>
            <Text size="xs" c="dimmed">
              {job.lastDoneOn ? t('card.lastDone', { date: serviceDate(job.lastDoneOn) }) : t('card.neverDone')}
            </Text>
          </div>
          <Group gap="xs" wrap="nowrap" style={{ flexShrink: 0 }}>
            {job.skipped ? (
              <Badge variant="light" color="gray">
                {t('card.switchedOff')}
              </Badge>
            ) : (
              <Stack gap={0} align="flex-end">
                <Badge variant="light" color={TIMING_COLORS[job.timing]}>
                  {t('card.dueOn', { date: serviceDate(job.dueOn) })}
                </Badge>
                {job.timing !== 'later' && (
                  <Text size="xs" c={TIMING_COLORS[job.timing]}>
                    {dueText(job.daysUntil)}
                  </Text>
                )}
              </Stack>
            )}
            {canEdit && !job.skipped && (
              <Button size="compact-sm" variant="light" loading={busyJob === job.jobId} onClick={() => doneToday(job)}>
                {t('card.doneToday')}
              </Button>
            )}
            {canEdit && (
              <Menu position="bottom-end" withinPortal>
                <Menu.Target>
                  <ActionIcon variant="subtle" color="gray" aria-label={job.jobName}>
                    <IconDots size={16} />
                  </ActionIcon>
                </Menu.Target>
                <Menu.Dropdown>
                  <Menu.Item onClick={() => skip(job, !job.skipped)}>
                    {job.skipped ? t('card.switchOn') : t('card.switchOff')}
                  </Menu.Item>
                </Menu.Dropdown>
              </Menu>
            )}
          </Group>
        </Group>
      ))}

      {records.length === 0 ? (
        jobs.length > 0 && (
          <Text size="sm" c="dimmed" mt="xs">
            {t('card.none')}
          </Text>
        )
      ) : (
        <Stack gap={6} mt={jobs.length > 0 ? 'sm' : 0}>
          <Text size="xs" fw={600} c="dimmed" tt="uppercase">
            {t('card.history')}
          </Text>
          {shown.map((r) => (
            <Group key={r.id} justify="space-between" wrap="nowrap" align="flex-start" gap="xs">
              <div style={{ minWidth: 0 }}>
                <Text size="sm">
                  {serviceDate(r.doneOn)} · {r.label}
                </Text>
                {(r.note || r.performedBy !== 'self') && (
                  <Text size="xs" c="dimmed" style={{ whiteSpace: 'pre-wrap' }}>
                    {[
                      r.performedBy === 'third_party' && r.performedByName
                        ? t('card.by_third_party', { name: r.performedByName })
                        : r.performedBy === 'member'
                          ? t('card.by_member')
                          : null,
                      r.costMinor != null ? formatMoney(r.costMinor, r.costCurrency ?? currency) : null,
                      r.note,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                )}
              </div>
              {canEdit && (
                <Group gap={2} wrap="nowrap" style={{ flexShrink: 0 }}>
                  <ActionIcon
                    variant="subtle"
                    color="gray"
                    aria-label={t('card.edit')}
                    onClick={() => setForm({ record: r })}
                  >
                    <IconPencil size={16} />
                  </ActionIcon>
                  <ActionIcon
                    variant="subtle"
                    color="gray"
                    aria-label={t('card.remove')}
                    onClick={() => setRemoving(r)}
                  >
                    <IconTrash size={16} />
                  </ActionIcon>
                </Group>
              )}
            </Group>
          ))}
          {records.length > SHOWN && (
            <Anchor component="button" type="button" size="sm" ta="left" onClick={() => setAll(!all)}>
              {all ? t('card.showLess') : t('card.showAll', { count: records.length })}
            </Anchor>
          )}
        </Stack>
      )}

      {form && (
        <RecordModal
          key={form.record?.id ?? 'new'}
          collectionId={collectionId}
          itemId={itemId}
          jobs={jobs}
          today={service.data.today}
          record={form.record}
          currency={currency}
          onClose={() => setForm(null)}
          onDone={refresh}
        />
      )}
      <ConfirmModal
        opened={removing !== null}
        title={t('card.removeTitle')}
        body={removing ? t('card.removeBody', { label: removing.label, date: serviceDate(removing.doneOn) }) : ''}
        confirmLabel={t('card.remove')}
        onClose={() => setRemoving(null)}
        onConfirm={async () => {
          if (!removing) return;
          try {
            await api(inCollection(collectionId, `/service/records/${removing.id}`), { method: 'DELETE' });
            await refresh();
            notifications.show({ message: t('card.removed') });
          } catch (err) {
            fail(err);
          }
          setRemoving(null);
        }}
      />
    </Card>
  );
}

/** Records a service (a job, or "something else" with its own words), or edits an existing record. */
function RecordModal({
  collectionId,
  itemId,
  jobs,
  today,
  record,
  currency,
  onClose,
  onDone,
}: {
  collectionId: string;
  itemId: string;
  jobs: ItemServiceJob[];
  today: string;
  record: ServiceRecord | null;
  currency: string;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const { t } = useTranslation(['service', 'common']);
  const guard = useInputGuard();
  const editing = record !== null;
  const [what, setWhat] = useState<string>(record?.jobId ?? (record ? OTHER : (jobs[0]?.jobId ?? OTHER)));
  const [label, setLabel] = useState(record && !record.jobId ? record.label : '');
  const [doneOn, setDoneOn] = useState(record?.doneOn ?? today ?? todayLocal());
  const [by, setBy] = useState<Performer>(record?.performedBy ?? 'self');
  const [byName, setByName] = useState(record?.performedByName ?? '');
  const [note, setNote] = useState(record?.note ?? '');
  const [cost, setCost] = useState<Money | null>(
    record?.costMinor != null ? { amountMinor: record.costMinor, currency: record.costCurrency ?? currency } : null,
  );
  const [busy, setBusy] = useState(false);
  const other = what === OTHER;
  const dateOk = /^\d{4}-\d{2}-\d{2}$/.test(doneOn);
  const valid = dateOk && (!other || label.trim() !== '') && (by !== 'third_party' || byName.trim() !== '');

  async function save() {
    if (guard.blocked() || !valid) return;
    setBusy(true);
    // A record someone else did keeps its member: it is only sent again if the choice changed.
    const keepsMember = record?.performedBy === 'member' && by === 'member';
    const common = {
      doneOn,
      ...(keepsMember ? {} : { performedBy: by, performedByName: by === 'third_party' ? byName.trim() : null }),
      note: note.trim() || null,
      // Only someone else's work has a cost; the server clears it when "Done by" moves away.
      ...(by === 'third_party' ? { cost } : {}),
    };
    try {
      if (record) {
        await api(inCollection(collectionId, `/service/records/${record.id}`), {
          method: 'PATCH',
          body: { version: record.version, ...common, ...(record.jobId ? {} : { label: label.trim() }) },
        });
      } else {
        await api(inCollection(collectionId, '/service/records'), {
          method: 'POST',
          body: { itemIds: [itemId], ...common, ...(other ? { label: label.trim() } : { jobId: what }) },
        });
      }
      await onDone();
      notifications.show({ message: t(editing ? 'card.saved' : 'card.recorded') });
      onClose();
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('card.failed') });
    } finally {
      setBusy(false);
    }
  }

  return (
    <InputGuard value={guard}>
      <Modal opened onClose={onClose} title={t(editing ? 'card.editTitle' : 'card.formTitle')}>
        <Stack>
          {(!editing || !record?.jobId) && (
            <>
              {!editing && (
                <Select
                  label={t('card.what')}
                  allowDeselect={false}
                  data={[
                    ...jobs.map((j) => ({ value: j.jobId, label: j.jobName })),
                    { value: OTHER, label: t('card.other') },
                  ]}
                  value={what}
                  onChange={(v) => setWhat(v ?? OTHER)}
                />
              )}
              {other && (
                <TextInput
                  label={t('card.label')}
                  value={label}
                  maxLength={120}
                  data-autofocus
                  onChange={(e) => setLabel(e.currentTarget.value)}
                />
              )}
            </>
          )}
          {editing && record?.jobId && (
            <Text size="sm" fw={500}>
              {record.label}
            </Text>
          )}
          <DayInput label={t('card.when')} value={doneOn} onChange={setDoneOn} />
          <Select
            label={t('card.who')}
            allowDeselect={false}
            data={[
              { value: 'self', label: t('card.whoSelf') },
              { value: 'third_party', label: t('card.whoThird') },
              ...(record?.performedBy === 'member' ? [{ value: 'member', label: t('card.by_member') }] : []),
            ]}
            value={by}
            onChange={(v) => setBy((v as Performer | null) ?? 'self')}
          />
          {by === 'third_party' && (
            <>
              <TextInput
                label={t('card.whoName')}
                value={byName}
                maxLength={200}
                onChange={(e) => setByName(e.currentTarget.value)}
              />
              <MoneyInput
                label={t('card.cost')}
                description={t('card.costHint')}
                currency={cost?.currency ?? currency}
                value={cost}
                onChange={setCost}
              />
            </>
          )}
          <Textarea
            label={t('card.note')}
            value={note}
            autosize
            minRows={2}
            maxLength={2000}
            onChange={(e) => setNote(e.currentTarget.value)}
          />
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              {t('common:cancel')}
            </Button>
            <Button loading={busy} disabled={!valid} onClick={save}>
              {t('card.save')}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </InputGuard>
  );
}
