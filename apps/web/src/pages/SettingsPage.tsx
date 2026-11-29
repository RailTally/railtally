// Settings (roadmap 1.23). One Save button for the whole page (asked for 2026-11-24): change
// anything, and a bar with Save / Discard appears at the bottom. Collection basics are
// owner-only; preferences can be changed by owners and editors. The trash acts at once.

import {
  Alert,
  Button,
  Checkbox,
  Group,
  Loader,
  Modal,
  MultiSelect,
  Paper,
  SegmentedControl,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Table,
  Tabs,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { CATEGORIES, REGIONS } from '@railtally/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { useParams, useSearchParams } from 'react-router';
import { AccountSection, SignInMethodsSection } from '../components/Account.tsx';
import { AccountsAdmin } from '../components/AccountsAdmin.tsx';
import { ApiTokens } from '../components/ApiTokens.tsx';
import { type BackupsData, BackupsSection, type Schedule, useBackups } from '../components/BackupsSection.tsx';
import { DangerZone } from '../components/DangerZone.tsx';
import { ItemOwnersSection } from '../components/ItemOwners.tsx';
import { People } from '../components/People.tsx';
import { ApiError, api, inCollection } from '../lib/api.ts';
import { useAuthStatus, useCollections } from '../lib/auth.ts';
import { CATEGORY_PLURALS } from '../lib/labels.ts';
import { type Category, type CollectionSettings, useReferenceList, useSettings } from '../lib/queries.ts';

const CURRENCIES = (() => {
  try {
    return Intl.supportedValuesOf('currency');
  } catch {
    return ['USD', 'CAD', 'EUR', 'GBP', 'AUD', 'JPY'];
  }
})();

// Browsers' lists often leave out "UTC" (the default for a new collection), so add it.
const TIMEZONES = (() => {
  try {
    return [...new Set(['UTC', ...Intl.supportedValuesOf('timeZone')])];
  } catch {
    return ['UTC'];
  }
})();

type CollectionFields = Pick<CollectionSettings['collection'], 'name' | 'baseCurrency' | 'units' | 'timezone'>;
type Prefs = CollectionSettings['settings'];

const changedKeys = <T extends object>(a: T, b: T) =>
  (Object.keys(a) as (keyof T)[]).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));

export function SettingsPage() {
  const { collectionId = '' } = useParams();
  const settings = useSettings(collectionId);
  const collections = useCollections(true);
  const role = collections.data?.find((c) => c.id === collectionId)?.role;
  const isAdmin = Boolean(useAuthStatus().data?.user?.isInstanceAdmin);
  const backups = useBackups(isAdmin);
  // Tabs (decided 2026-11-27); the tab is in the address so a link or reload keeps it.
  const [params, setParams] = useSearchParams();
  const tabs = [
    { value: 'general', label: 'General' },
    { value: 'lists', label: 'Lists & scales' },
    { value: 'people', label: 'People' },
    { value: 'tokens', label: 'API tokens' },
    { value: 'trash', label: 'Trash' },
    { value: 'account', label: 'Account' },
    ...(isAdmin ? [{ value: 'admin', label: 'Admin' }] : []),
  ];
  const tab = tabs.some((t) => t.value === params.get('tab')) ? (params.get('tab') as string) : 'general';
  if (!settings.data || !role || (isAdmin && !backups.data)) return <Loader />;
  return (
    <Stack gap="md" maw={760} pb={96}>
      <Title order={2}>Settings</Title>
      <Tabs value={tab} onChange={(v) => v && setParams({ tab: v }, { replace: true })}>
        <Tabs.List>
          {tabs.map((t) => (
            <Tabs.Tab key={t.value} value={t.value}>
              {t.label}
            </Tabs.Tab>
          ))}
        </Tabs.List>
      </Tabs>
      <SettingsForm
        tab={tab}
        key={`${settings.data.collection.version}-${JSON.stringify(settings.data.settings)}-${JSON.stringify(backups.data?.schedule ?? null)}-${settings.data.install.onlineLookup}`}
        collectionId={collectionId}
        data={settings.data}
        backups={isAdmin ? (backups.data ?? null) : null}
        isOwner={role === 'owner'}
        canEdit={role !== 'viewer'}
      />
      {tab === 'people' && <People collectionId={collectionId} />}
      {tab === 'people' && <ItemOwnersSection collectionId={collectionId} canEdit={role !== 'viewer'} />}
      {tab === 'tokens' && <ApiTokens collectionId={collectionId} role={role} />}
      {tab === 'trash' && (
        <TrashSection collectionId={collectionId} canEdit={role !== 'viewer'} isOwner={role === 'owner'} />
      )}
      {tab === 'account' && <AccountSection />}
      {tab === 'account' && <SignInMethodsSection />}
      {tab === 'admin' && isAdmin && <AccountsAdmin collectionId={collectionId} />}
      {tab === 'admin' && isAdmin && <DangerZone />}
    </Stack>
  );
}

function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <Paper withBorder p="md" radius="md">
      <Stack gap="sm">
        <div>
          <Title order={4}>{title}</Title>
          {description && (
            <Text size="sm" c="dimmed">
              {description}
            </Text>
          )}
        </div>
        {children}
      </Stack>
    </Paper>
  );
}

function SettingsForm({
  tab,
  collectionId,
  data,
  backups,
  isOwner,
  canEdit,
}: {
  tab: string;
  collectionId: string;
  data: CollectionSettings;
  backups: BackupsData | null;
  isOwner: boolean;
  canEdit: boolean;
}) {
  const queryClient = useQueryClient();
  const scales = useReferenceList(collectionId, 'scale');
  const initialC: CollectionFields = {
    name: data.collection.name,
    baseCurrency: data.collection.baseCurrency,
    units: data.collection.units,
    timezone: data.collection.timezone,
  };
  const [c, setC] = useState(initialC);
  const [p, setP] = useState<Prefs>(data.settings);
  const [schedule, setSchedule] = useState<Schedule | null>(backups?.schedule ?? null);
  const [lookup, setLookup] = useState(data.install.onlineLookup);
  const [busy, setBusy] = useState(false);
  const setPref = <K extends keyof Prefs>(k: K, v: Prefs[K]) =>
    setP((s) => {
      const next = { ...s, [k]: v };
      // Mirror the server rule: the default scale is one of My scales; one scale = the default.
      const mine = next['scales.mine'];
      if (mine.length === 1) next['items.default_scale_id'] = mine[0] ?? null;
      else if (mine.length > 1 && next['items.default_scale_id'] && !mine.includes(next['items.default_scale_id'])) {
        next['items.default_scale_id'] = null;
      }
      return next;
    });

  const cChanged = isOwner ? changedKeys(c, initialC) : [];
  const pChanged = canEdit ? changedKeys(p, data.settings) : [];
  const scheduleChanged = Boolean(backups && schedule && JSON.stringify(schedule) !== JSON.stringify(backups.schedule));
  // Only the administrator sees (and so can change) install-wide switches.
  const lookupChanged = Boolean(backups) && lookup !== data.install.onlineLookup;
  const dirty = cChanged.length + pChanged.length > 0 || scheduleChanged || lookupChanged;
  const scaleOptions = (scales.data ?? []).map((x) => ({ value: x.id, label: x.name }));
  const mine = p['scales.mine'];

  const save = async () => {
    if (!c.name.trim()) {
      notifications.show({ color: 'red', message: 'The collection needs a name.' });
      return;
    }
    setBusy(true);
    try {
      if (pChanged.length) {
        await api(inCollection(collectionId, '/settings'), {
          method: 'PATCH',
          body: Object.fromEntries(pChanged.map((k) => [k, p[k]])),
        });
      }
      if (scheduleChanged && schedule) {
        await api('/api/admin/archives/schedule', { method: 'PUT', body: schedule });
        await queryClient.invalidateQueries({ queryKey: ['admin-archives'] });
      }
      if (lookupChanged) {
        await api('/api/admin/settings', { method: 'PUT', body: { onlineLookup: lookup } });
      }
      if (cChanged.length) {
        await api(inCollection(collectionId, ''), {
          method: 'PATCH',
          body: { version: data.collection.version, ...Object.fromEntries(cChanged.map((k) => [k, c[k]])) },
        });
      }
      await queryClient.invalidateQueries({ queryKey: [collectionId] });
      await queryClient.invalidateQueries({ queryKey: ['collections'] });
      notifications.show({ message: 'Settings saved' });
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : 'Could not save.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {tab === 'general' && (
        <Section title="Collection" description={isOwner ? undefined : 'Only the owner can change these.'}>
          <TextInput
            label="Name"
            value={c.name}
            onChange={(e) => setC({ ...c, name: e.currentTarget.value })}
            disabled={!isOwner}
          />
          <Group grow align="flex-start">
            <Select
              label="Base currency"
              description="Costs and totals are shown in this currency. Locked once you have orders."
              data={CURRENCIES}
              value={c.baseCurrency}
              onChange={(v) => v && setC({ ...c, baseCurrency: v })}
              searchable
              allowDeselect={false}
              disabled={!isOwner}
            />
            <Select
              label="Timezone"
              data={TIMEZONES}
              value={c.timezone}
              onChange={(v) => v && setC({ ...c, timezone: v })}
              searchable
              allowDeselect={false}
              disabled={!isOwner}
            />
          </Group>
          <div>
            <Text size="sm" fw={500} mb={4}>
              Units
            </Text>
            <SegmentedControl
              value={c.units}
              onChange={(v) => setC({ ...c, units: v as CollectionFields['units'] })}
              disabled={!isOwner}
              data={[
                { value: 'imperial', label: 'Imperial (oz, in, ft)' },
                { value: 'metric', label: 'Metric (g, mm, m)' },
              ]}
            />
          </div>
        </Section>
      )}
      {tab === 'lists' && (
        <>
          <Section title="Scales">
            <MultiSelect
              label="My scales"
              description="Manufacturers and product lines that only make other scales are hidden from dropdowns. Leave empty to see everything."
              data={scaleOptions}
              value={mine}
              onChange={(v) => setPref('scales.mine', v)}
              searchable
              disabled={!canEdit}
            />
            <Select
              label="Default scale for new items"
              description={
                mine.length === 1
                  ? 'Set automatically: it is your only scale.'
                  : mine.length > 1
                    ? 'One of My scales.'
                    : undefined
              }
              data={mine.length ? scaleOptions.filter((o) => mine.includes(o.value)) : scaleOptions}
              value={p['items.default_scale_id']}
              onChange={(v) => setPref('items.default_scale_id', v)}
              searchable
              clearable
              disabled={!canEdit || mine.length === 1}
            />
          </Section>

          <Section
            title="My regions"
            description="Road name dropdowns offer railways from these regions (plus any with no country). Adding a region loads its railways and locomotive models when you save; unticking one only hides them, nothing is deleted. Lists and search still show everything."
          >
            <SimpleGrid cols={{ base: 1, sm: 2, md: 3 }} spacing="xs">
              {REGIONS.map((region) => {
                const regions = p['regions.mine'];
                const checked = regions.includes(region.key);
                return (
                  <Checkbox
                    key={region.key}
                    label={region.label}
                    checked={checked}
                    // At least one region: with none, the next seed would fall back to North America.
                    disabled={!canEdit || (checked && regions.length === 1)}
                    onChange={(e) =>
                      setPref(
                        'regions.mine',
                        e.currentTarget.checked ? [...regions, region.key] : regions.filter((x) => x !== region.key),
                      )
                    }
                  />
                );
              })}
            </SimpleGrid>
          </Section>

          <Section
            title="Categories"
            description="Unticked categories leave the sidebar. Their items stay, and still show under All items."
          >
            <SimpleGrid cols={{ base: 2, sm: 3 }} spacing="xs">
              {CATEGORIES.map((cat) => (
                <Checkbox
                  key={cat}
                  label={CATEGORY_PLURALS[cat]}
                  checked={!p['display.hidden_categories'].includes(cat)}
                  disabled={!canEdit}
                  onChange={(e) =>
                    setPref(
                      'display.hidden_categories',
                      e.currentTarget.checked
                        ? p['display.hidden_categories'].filter((x) => x !== cat)
                        : [...p['display.hidden_categories'], cat as Category],
                    )
                  }
                />
              ))}
            </SimpleGrid>
          </Section>
        </>
      )}
      {tab === 'general' && (
        <Section title="Display and exports">
          <div>
            <Text size="sm" fw={500} mb={4}>
              Condition scale
            </Text>
            <SegmentedControl
              value={p['display.condition_scale']}
              onChange={(v) => setPref('display.condition_scale', v as Prefs['display.condition_scale'])}
              disabled={!canEdit}
              data={[
                { value: 'plain', label: 'Plain words (Excellent, Good…)' },
                { value: 'collector', label: 'Collector grades (C1–C10)' },
              ]}
            />
            <Text size="xs" c="dimmed" mt={4}>
              Only changes how condition is shown and picked; what's stored stays the same.
            </Text>
          </div>
          <Select
            label="Insurance export value"
            description="Which value an insurance export reports by default."
            data={[
              { value: 'replacement', label: 'Replacement cost' },
              { value: 'actual_cash', label: 'Actual cash value' },
              { value: 'both', label: 'Both' },
            ]}
            value={p['insurance.default_value_kind']}
            onChange={(v) => v && setPref('insurance.default_value_kind', v as Prefs['insurance.default_value_kind'])}
            allowDeselect={false}
            disabled={!canEdit}
          />
          <Switch
            label="Track spending that isn't for items"
            description="Adds expense lines (paint, tools, club dues) to orders and spend totals."
            checked={p['spend_tracking.enabled']}
            onChange={(e) => setPref('spend_tracking.enabled', e.currentTarget.checked)}
            disabled={!canEdit}
          />
        </Section>
      )}
      {tab === 'admin' && (
        <>
          {backups && schedule && <BackupsSection data={backups} schedule={schedule} onSchedule={setSchedule} />}

          {backups && (
            <Section
              title="Online lookups"
              description="Applies to everyone on this install. Only administrators see this."
            >
              <Switch
                label="Look up road names on Wikidata"
                description="Adds a Look up button when editing a road name: it finds the official name, reporting mark, years and mergers. The name you search for is sent to Wikidata (wikidata.org); nothing else is. Needs this server to reach the internet."
                checked={lookup}
                onChange={(e) => setLookup(e.currentTarget.checked)}
              />
            </Section>
          )}
        </>
      )}

      {dirty && (
        <Paper
          withBorder
          shadow="md"
          p="sm"
          radius="md"
          style={{ position: 'sticky', bottom: 'calc(var(--app-shell-footer-offset, 0rem) + 12px)', zIndex: 5 }}
        >
          <Group justify="space-between">
            <Text size="sm">You have unsaved changes.</Text>
            <Group gap="xs">
              <Button
                variant="default"
                onClick={() => {
                  setC(initialC);
                  setP(data.settings);
                  setSchedule(backups?.schedule ?? null);
                  setLookup(data.install.onlineLookup);
                }}
              >
                Discard
              </Button>
              <Button onClick={save} loading={busy}>
                Save settings
              </Button>
            </Group>
          </Group>
        </Paper>
      )}
    </>
  );
}

interface TrashEntry {
  type: string;
  id: string;
  name: string | null;
  deletedAt: number;
  childCount?: number;
}

const TYPE_LABELS: Record<string, string> = {
  item: 'Item',
  product: 'Catalog entry',
  order: 'Order',
  road_name: 'Road name',
  manufacturer: 'Manufacturer',
  location: 'Location',
};

interface PurgeResult {
  deleted: number;
  kept: { type: string; id: string; name: string | null; reason: string }[];
  filesRemoved: number;
}

/**
 * Restore, plus permanent delete for owners (decided 2026-11-27): "Empty trash" for all of
 * it and "Delete forever" per row, each confirmed first. Things still in use stay, with why.
 */
function TrashSection({
  collectionId,
  canEdit,
  isOwner,
}: {
  collectionId: string;
  canEdit: boolean;
  isOwner: boolean;
}) {
  const queryClient = useQueryClient();
  const trash = useQuery({
    queryKey: [collectionId, 'trash'],
    queryFn: async () => (await api<{ items: TrashEntry[] }>(inCollection(collectionId, '/trash'))).items,
  });
  // null = closed; 'all' = Empty trash; an entry = Delete forever on that one.
  const [confirm, setConfirm] = useState<'all' | TrashEntry | null>(null);
  const [busy, setBusy] = useState(false);
  const [kept, setKept] = useState<PurgeResult['kept']>([]);
  const restore = async (t: TrashEntry) => {
    try {
      await api(inCollection(collectionId, '/trash/restore'), { method: 'POST', body: { type: t.type, id: t.id } });
      await queryClient.invalidateQueries({ queryKey: [collectionId] });
      notifications.show({ message: `Restored "${t.name ?? 'item'}"` });
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : 'Failed' });
    }
  };
  const purge = async () => {
    if (!confirm) return;
    setBusy(true);
    try {
      const result =
        confirm === 'all'
          ? await api<PurgeResult>(inCollection(collectionId, '/trash/empty'), { method: 'POST' })
          : await api<PurgeResult>(inCollection(collectionId, '/trash/purge'), {
              method: 'POST',
              body: { type: confirm.type, id: confirm.id },
            });
      setKept(result.kept);
      setConfirm(null);
      await queryClient.invalidateQueries({ queryKey: [collectionId] });
      const files = result.filesRemoved
        ? ` and ${result.filesRemoved} unused file${result.filesRemoved === 1 ? '' : 's'}`
        : '';
      notifications.show({
        message:
          result.deleted || result.filesRemoved
            ? `Deleted ${result.deleted} thing${result.deleted === 1 ? '' : 's'} forever${files}.`
            : 'Nothing could be deleted.',
      });
    } catch (err) {
      setConfirm(null);
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : 'Failed' });
    } finally {
      setBusy(false);
    }
  };
  const count = trash.data?.length ?? 0;
  return (
    <Section
      title="Trash"
      description="Deleted things stay here until you restore them or delete them forever. Nothing is removed automatically."
    >
      {isOwner && (
        <Group justify="space-between">
          <Text size="sm" c="dimmed">
            Emptying the trash also removes photos and receipts nothing uses any more.
          </Text>
          <Button size="xs" color="red" variant="light" onClick={() => setConfirm('all')}>
            Empty trash
          </Button>
        </Group>
      )}
      {kept.length > 0 && (
        <Alert color="orange" variant="light" title="Kept in the trash" withCloseButton onClose={() => setKept([])}>
          {kept.map((k) => (
            <Text size="sm" key={`${k.type}:${k.id}`}>
              {k.name ?? '(no name)'}: {k.reason}
            </Text>
          ))}
        </Alert>
      )}
      {trash.data && count === 0 && (
        <Text size="sm" c="dimmed">
          The trash is empty.
        </Text>
      )}
      {trash.data && count > 0 && (
        <Table>
          <Table.Tbody>
            {trash.data.map((t) => (
              <Table.Tr key={`${t.type}:${t.id}`}>
                <Table.Td>
                  <Text size="sm">{t.name ?? '(no name)'}</Text>
                  <Text size="xs" c="dimmed">
                    {TYPE_LABELS[t.type] ?? t.type.replace(/_/g, ' ')}
                    {t.childCount ? ` and ${t.childCount} item${t.childCount === 1 ? '' : 's'} in it` : ''} · deleted{' '}
                    {new Date(t.deletedAt).toLocaleDateString()}
                  </Text>
                </Table.Td>
                <Table.Td w={isOwner ? 220 : 100}>
                  <Group gap="xs" wrap="nowrap" justify="flex-end">
                    {canEdit && (
                      <Button size="xs" variant="default" onClick={() => restore(t)}>
                        Restore
                      </Button>
                    )}
                    {isOwner && (
                      <Button size="xs" variant="subtle" color="red" onClick={() => setConfirm(t)}>
                        Delete forever
                      </Button>
                    )}
                  </Group>
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
      <Modal
        opened={confirm !== null}
        onClose={() => setConfirm(null)}
        title={confirm === 'all' ? 'Empty the trash?' : 'Delete forever?'}
      >
        <Stack>
          <Text size="sm">
            {confirm === 'all'
              ? `Everything in the trash (${count} ${count === 1 ? 'thing' : 'things'}) is deleted for good, with its photos, history and values. Anything still in use stays in the trash.`
              : confirm
                ? `"${confirm.name ?? '(no name)'}" is deleted for good, with its photos, history and values.`
                : ''}
          </Text>
          <Text size="sm" fw={600}>
            This can't be undone, except by restoring a backup.
          </Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setConfirm(null)}>
              Cancel
            </Button>
            <Button color="red" loading={busy} onClick={purge}>
              {confirm === 'all' ? 'Empty trash' : 'Delete forever'}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Section>
  );
}
