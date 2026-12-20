// Settings (roadmap 1.23). One Save button for the whole page (asked for 2026-11-24): change
// anything, and a bar with Save / Discard appears at the bottom. Collection basics are
// owner-only; preferences can be changed by owners and editors. The trash acts at once.

import {
  Alert,
  Button,
  Checkbox,
  Group,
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
  Tooltip,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { CATEGORIES, REGIONS } from '@railtally/shared';
import { IconDownload } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams, useSearchParams } from 'react-router';
import { AboutSection } from '../components/AboutSection.tsx';
import { AccountSection, LanguageSection, SignInMethodsSection } from '../components/Account.tsx';
import { AccountsAdmin } from '../components/AccountsAdmin.tsx';
import { ApiTokens } from '../components/ApiTokens.tsx';
import { type BackupsData, BackupsSection, type Schedule, useBackups } from '../components/BackupsSection.tsx';
import { CatalogBulk } from '../components/CatalogBulk.tsx';
import { CatalogKeySection } from '../components/CatalogKeySection.tsx';
import { DangerZone } from '../components/DangerZone.tsx';
import { useDemoSandbox } from '../components/Demo.tsx';
import { ItemOwnersSection } from '../components/ItemOwners.tsx';
import { LoadError } from '../components/LoadError.tsx';
import { Loading } from '../components/Loading.tsx';
import { NetworkSection } from '../components/NetworkSection.tsx';
import { People } from '../components/People.tsx';
import { SecurityCheck, SessionsSection, TwoStepSection } from '../components/SecuritySections.tsx';
import { SignInSettings } from '../components/SignInSettings.tsx';
import { labelMap } from '../i18n/index.ts';
import { ApiError, api, inCollection } from '../lib/api.ts';
import { useAuthStatus, useCollections } from '../lib/auth.ts';
import { browserDateExample } from '../lib/dates.ts';
import { CATEGORY_PLURALS, REGION_LABELS } from '../lib/labels.ts';
import { usePageTitle } from '../lib/page-title.ts';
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

type InstallSwitches = {
  onlineLookup: boolean;
  catalogLookup: boolean;
  catalogSubmit: boolean;
  updateCheck: boolean;
};

/**
 * Whether the form turns sending off (either switch) on an install that has already sent to
 * the catalog: then Settings says what was sent stays there under CC0.
 */
export function sendingTurnedOff(
  saved: Pick<CollectionSettings['install'], 'catalogLookup' | 'catalogSubmit' | 'catalogSent'>,
  lookup: boolean,
  submit: boolean,
): boolean {
  return saved.catalogSent && saved.catalogLookup && saved.catalogSubmit && !(lookup && submit);
}

/** The install-wide switches that differ from what the form loaded. */
export function changedSwitches(loaded: InstallSwitches, now: InstallSwitches): Partial<InstallSwitches> {
  return Object.fromEntries(
    (Object.keys(now) as (keyof InstallSwitches)[]).filter((k) => now[k] !== loaded[k]).map((k) => [k, now[k]]),
  );
}

export function SettingsPage() {
  const { collectionId = '' } = useParams();
  const { t } = useTranslation('settings');
  usePageTitle(t('title'));
  const settings = useSettings(collectionId);
  const collections = useCollections(true);
  const role = collections.data?.find((c) => c.id === collectionId)?.role;
  const status = useAuthStatus().data;
  const isAdmin = Boolean(status?.user?.isInstanceAdmin);
  // Phones and other devices: the desktop app's own window only.
  const desktopApp = Boolean(status?.desktopApp);
  const backups = useBackups(isAdmin);
  // Tabs (decided 2026-11-27); the tab is in the address so a link or reload keeps it.
  const [params, setParams] = useSearchParams();
  // Demo visitors (railtally.app) can't invite people, make API tokens, change sign-in or open
  // admin screens. Those tabs show greyed out (decided 2026-11-30), so visitors see they exist.
  const demo = Boolean(useDemoSandbox());
  const tabs: { value: string; label: string; disabled?: boolean }[] = [
    // The tabs everyone has come first, in a fixed order; the ones that appear only when switched
    // on or for administrators go after them, so turning one on never shifts the others (the maintainer,
    // 2026-12-12).
    { value: 'general', label: t('tabs.general') },
    { value: 'lists', label: t('tabs.lists') },
    { value: 'trash', label: t('tabs.trash') },
    { value: 'people', label: t('tabs.people'), disabled: demo },
    { value: 'tokens', label: t('tabs.tokens'), disabled: demo },
    { value: 'account', label: t('tabs.account'), disabled: demo },
    { value: 'about', label: t('tabs.about') },
    // Sending to the community catalog (D4 S5): editors, once an administrator turned it on.
    ...(settings.data?.install.catalogLookup && settings.data.install.catalogSubmit && role && role !== 'viewer'
      ? [{ value: 'catalog', label: t('tabs.catalog'), disabled: demo }]
      : []),
    ...(isAdmin || demo ? [{ value: 'admin', label: t('tabs.admin'), disabled: demo }] : []),
  ];
  const tab = tabs.some((x) => x.value === params.get('tab') && !x.disabled)
    ? (params.get('tab') as string)
    : 'general';
  // A failed first load shows why with Try again, never an endless spinner (pre-beta review).
  // Only while the data is missing: a failed background refresh keeps the page (and any
  // unsaved edits) on screen with the data it already has.
  const failed =
    (!settings.data && settings.error) ||
    (!collections.data && collections.error) ||
    (isAdmin && !backups.data && backups.error) ||
    null;
  if (failed) {
    return (
      <LoadError
        error={failed}
        retry={() => Promise.all([settings.refetch(), collections.refetch(), ...(isAdmin ? [backups.refetch()] : [])])}
      />
    );
  }
  if (!settings.data || !role || (isAdmin && !backups.data)) return <Loading />;
  return (
    <Stack gap="md" pb={96}>
      <Title order={2}>{t('title')}</Title>
      <Tabs value={tab} onChange={(v) => v && setParams({ tab: v }, { replace: true })}>
        <Tabs.List>
          {tabs.map((x) =>
            x.disabled ? (
              <Tooltip key={x.value} label={t('demoDisabled')}>
                <span>
                  <Tabs.Tab value={x.value} disabled>
                    {x.label}
                  </Tabs.Tab>
                </span>
              </Tooltip>
            ) : (
              <Tabs.Tab key={x.value} value={x.value}>
                {x.label}
              </Tabs.Tab>
            ),
          )}
        </Tabs.List>
      </Tabs>
      {demo && (
        <Text size="xs" c="dimmed" mt={-8}>
          {t('demoDisabledNote')}
        </Text>
      )}
      <SettingsForm
        tab={tab}
        key={`${settings.data.collection.version}-${JSON.stringify(settings.data.settings)}-${JSON.stringify(backups.data?.schedule ?? null)}-${settings.data.install.onlineLookup}-${settings.data.install.catalogLookup}-${settings.data.install.catalogSubmit}-${settings.data.install.updateCheck}`}
        collectionId={collectionId}
        data={settings.data}
        backups={isAdmin ? (backups.data ?? null) : null}
        isOwner={role === 'owner'}
        canEdit={role !== 'viewer'}
      />
      {tab === 'people' && <People collectionId={collectionId} />}
      {tab === 'people' && <ItemOwnersSection collectionId={collectionId} canEdit={role !== 'viewer'} />}
      {tab === 'tokens' && <ApiTokens collectionId={collectionId} role={role} />}
      {tab === 'catalog' && <CatalogBulk collectionId={collectionId} />}
      {tab === 'trash' && (
        <TrashSection collectionId={collectionId} canEdit={role !== 'viewer'} isOwner={role === 'owner'} />
      )}
      {tab === 'account' && <AccountSection />}
      {tab === 'account' && <SignInMethodsSection />}
      {tab === 'account' && !demo && <TwoStepSection />}
      {tab === 'account' && !demo && <SessionsSection />}
      {tab === 'account' && <LanguageSection />}
      {tab === 'admin' && isAdmin && <AccountsAdmin collectionId={collectionId} />}
      {tab === 'admin' && isAdmin && <SignInSettings />}
      {tab === 'admin' && isAdmin && !demo && <SecurityCheck />}
      {tab === 'admin' && isAdmin && <CatalogKeySection />}
      {tab === 'admin' && isAdmin && desktopApp && <NetworkSection />}
      {tab === 'admin' && isAdmin && <DangerZone />}
      {tab === 'about' && <AboutSection />}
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
  const { t } = useTranslation('settings');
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
  const [catalogLookup, setCatalogLookup] = useState(data.install.catalogLookup);
  const [catalogSubmit, setCatalogSubmit] = useState(data.install.catalogSubmit);
  const [updateCheck, setUpdateCheck] = useState(data.install.updateCheck);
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
  const lookupChanged =
    Boolean(backups) &&
    (lookup !== data.install.onlineLookup ||
      catalogLookup !== data.install.catalogLookup ||
      catalogSubmit !== data.install.catalogSubmit ||
      updateCheck !== data.install.updateCheck);
  const dirty = cChanged.length + pChanged.length > 0 || scheduleChanged || lookupChanged;
  const scaleOptions = (scales.data ?? []).map((x) => ({ value: x.id, label: x.name }));
  const mine = p['scales.mine'];

  const save = async () => {
    if (!c.name.trim()) {
      notifications.show({ color: 'red', message: t('needName') });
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
        // Only the switches changed here: a form loaded before someone else's change must not
        // put it back (Codex adversarial review 2026-12-10).
        await api('/api/admin/settings', {
          method: 'PUT',
          body: changedSwitches(data.install, { onlineLookup: lookup, catalogLookup, catalogSubmit, updateCheck }),
        });
        await queryClient.invalidateQueries({ queryKey: ['admin-update'] });
      }
      if (cChanged.length) {
        await api(inCollection(collectionId, ''), {
          method: 'PATCH',
          body: { version: data.collection.version, ...Object.fromEntries(cChanged.map((k) => [k, c[k]])) },
        });
      }
      await queryClient.invalidateQueries({ queryKey: [collectionId] });
      await queryClient.invalidateQueries({ queryKey: ['collections'] });
      notifications.show({ message: t('saved') });
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('saveFailed') });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {tab === 'general' && (
        <Section title={t('collection.title')} description={isOwner ? undefined : t('collection.ownerOnly')}>
          <TextInput
            label={t('collection.name')}
            value={c.name}
            onChange={(e) => setC({ ...c, name: e.currentTarget.value })}
            disabled={!isOwner}
          />
          <Group grow align="flex-start">
            <Select
              label={t('collection.currency')}
              description={t('collection.currencyHint')}
              data={CURRENCIES}
              value={c.baseCurrency}
              onChange={(v) => v && setC({ ...c, baseCurrency: v })}
              searchable
              allowDeselect={false}
              disabled={!isOwner}
            />
            <Select
              label={t('collection.timezone')}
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
              {t('collection.units')}
            </Text>
            <SegmentedControl
              aria-label={t('collection.units')}
              value={c.units}
              onChange={(v) => setC({ ...c, units: v as CollectionFields['units'] })}
              disabled={!isOwner}
              data={[
                { value: 'imperial', label: t('units.imperial') },
                { value: 'metric', label: t('units.metric') },
              ]}
            />
          </div>
        </Section>
      )}
      {tab === 'lists' && (
        <>
          <Section title={t('scales.title')}>
            <MultiSelect
              label={t('scales.mine')}
              description={t('scales.mineHint')}
              data={scaleOptions}
              value={mine}
              onChange={(v) => setPref('scales.mine', v)}
              searchable
              disabled={!canEdit}
            />
            <Select
              label={t('scales.default')}
              description={
                mine.length === 1 ? t('scales.defaultOnly') : mine.length > 1 ? t('scales.defaultOneOf') : undefined
              }
              data={mine.length ? scaleOptions.filter((o) => mine.includes(o.value)) : scaleOptions}
              value={p['items.default_scale_id']}
              onChange={(v) => setPref('items.default_scale_id', v)}
              searchable
              clearable
              disabled={!canEdit || mine.length === 1}
            />
          </Section>

          <Section title={t('regions.title')} description={t('regions.hint')}>
            <SimpleGrid cols={{ base: 1, sm: 2, md: 3 }} spacing="xs">
              {REGIONS.map((region) => {
                const regions = p['regions.mine'];
                const checked = regions.includes(region.key);
                return (
                  <Checkbox
                    key={region.key}
                    label={REGION_LABELS[region.key]}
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

          <Section title={t('categories.title')} description={t('categories.hint')}>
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
        <Section title={t('display.title')}>
          <div>
            <Text size="sm" fw={500} mb={4}>
              {t('display.condition')}
            </Text>
            <SegmentedControl
              aria-label={t('display.condition')}
              value={p['display.condition_scale']}
              onChange={(v) => setPref('display.condition_scale', v as Prefs['display.condition_scale'])}
              disabled={!canEdit}
              data={[
                { value: 'plain', label: t('display.plain') },
                { value: 'collector', label: t('display.collector') },
              ]}
            />
            <Text size="xs" c="dimmed" mt={4}>
              {t('display.conditionHint')}
            </Text>
          </div>
          <Select
            label={t('display.insurance')}
            description={t('display.insuranceHint')}
            data={[
              { value: 'replacement', label: t('display.replacement') },
              { value: 'actual_cash', label: t('display.actualCash') },
              { value: 'both', label: t('display.both') },
            ]}
            value={p['insurance.default_value_kind']}
            onChange={(v) => v && setPref('insurance.default_value_kind', v as Prefs['insurance.default_value_kind'])}
            allowDeselect={false}
            disabled={!canEdit}
          />
          <Select
            label={t('display.dateOrder')}
            description={t('display.dateOrderHint')}
            data={[
              { value: 'auto', label: t('display.dateOrderAuto', { example: browserDateExample() }) },
              { value: 'mdy', label: t('display.dateOrderMdy') },
              { value: 'dmy', label: t('display.dateOrderDmy') },
            ]}
            value={p['import.date_order']}
            onChange={(v) => v && setPref('import.date_order', v as Prefs['import.date_order'])}
            allowDeselect={false}
            disabled={!canEdit}
          />
          <Switch
            label={t('display.spend')}
            description={t('display.spendHint')}
            checked={p['spend_tracking.enabled']}
            onChange={(e) => setPref('spend_tracking.enabled', e.currentTarget.checked)}
            disabled={!canEdit}
          />
        </Section>
      )}
      {tab === 'general' && (
        // Export everything (decided 2026-12-15): ordinary files that open without RailTally.
        <Section title={t('everything.title')} description={t('everything.hint')}>
          <Group>
            <Button
              component="a"
              href={inCollection(collectionId, '/export/everything.zip')}
              download
              variant="default"
              leftSection={<IconDownload size={16} />}
            >
              {t('everything.download')}
            </Button>
          </Group>
        </Section>
      )}
      {tab === 'admin' && (
        <>
          {backups && schedule && <BackupsSection data={backups} schedule={schedule} onSchedule={setSchedule} />}

          {backups && (
            <Section title={t('lookup.title')} description={t('lookup.hint')}>
              <Switch
                label={t('lookup.label')}
                description={t('lookup.labelHint')}
                checked={lookup}
                onChange={(e) => setLookup(e.currentTarget.checked)}
              />
              <Switch
                label={t('lookup.catalogLabel')}
                description={t('lookup.catalogHint')}
                checked={catalogLookup}
                onChange={(e) => setCatalogLookup(e.currentTarget.checked)}
              />
              <Switch
                ml="xl"
                label={t('lookup.submitLabel')}
                description={t('lookup.submitHint')}
                checked={catalogSubmit && catalogLookup}
                disabled={!catalogLookup}
                onChange={(e) => setCatalogSubmit(e.currentTarget.checked)}
              />
              {sendingTurnedOff(data.install, catalogLookup, catalogSubmit) && (
                <Text ml="xl" size="sm" c="dimmed">
                  {t('lookup.submitOffNote')}
                </Text>
              )}
              <Switch
                label={t('lookup.updateLabel')}
                description={t('lookup.updateHint')}
                checked={updateCheck}
                onChange={(e) => setUpdateCheck(e.currentTarget.checked)}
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
          style={{
            position: 'sticky',
            bottom: 'calc(var(--app-shell-footer-offset, 0rem) + env(safe-area-inset-bottom) + 12px)',
            zIndex: 5,
          }}
        >
          <Group justify="space-between">
            <Text size="sm">{t('unsaved')}</Text>
            <Group gap="xs">
              <Button
                variant="default"
                onClick={() => {
                  setC(initialC);
                  setP(data.settings);
                  setSchedule(backups?.schedule ?? null);
                  setLookup(data.install.onlineLookup);
                  setCatalogLookup(data.install.catalogLookup);
                  setCatalogSubmit(data.install.catalogSubmit);
                  setUpdateCheck(data.install.updateCheck);
                }}
              >
                {t('discard')}
              </Button>
              <Button onClick={save} loading={busy}>
                {t('saveSettings')}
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

const TRASH_TYPES = [
  'item',
  'product',
  'order',
  'road_name',
  'manufacturer',
  'location',
  'series',
  'series_entry',
] as const;
const TYPE_LABELS = labelMap('settings:trash.type', TRASH_TYPES) as Record<string, string>;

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
  const { t } = useTranslation(['settings', 'common']);
  const queryClient = useQueryClient();
  const trash = useQuery({
    queryKey: [collectionId, 'trash'],
    queryFn: async () => (await api<{ items: TrashEntry[] }>(inCollection(collectionId, '/trash'))).items,
  });
  // null = closed; 'all' = Empty trash; an entry = Delete forever on that one.
  const [confirm, setConfirm] = useState<'all' | TrashEntry | null>(null);
  const [busy, setBusy] = useState(false);
  const [kept, setKept] = useState<PurgeResult['kept']>([]);
  const restore = async (entry: TrashEntry) => {
    try {
      await api(inCollection(collectionId, '/trash/restore'), {
        method: 'POST',
        body: { type: entry.type, id: entry.id },
      });
      await queryClient.invalidateQueries({ queryKey: [collectionId] });
      notifications.show({ message: t('trash.restored', { name: entry.name ?? t('trash.anItem') }) });
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('trash.failed') });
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
      const files = result.filesRemoved ? t('trash.andFiles', { count: result.filesRemoved }) : '';
      notifications.show({
        message:
          result.deleted || result.filesRemoved
            ? t('trash.deleted', { count: result.deleted, files })
            : t('trash.nothing'),
      });
    } catch (err) {
      setConfirm(null);
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('trash.failed') });
    } finally {
      setBusy(false);
    }
  };
  const count = trash.data?.length ?? 0;
  return (
    <Section title={t('trash.title')} description={t('trash.hint')}>
      {isOwner && (
        <Group justify="space-between">
          <Text size="sm" c="dimmed">
            {t('trash.emptyHint')}
          </Text>
          <Button size="xs" color="red" variant="light" onClick={() => setConfirm('all')}>
            {t('trash.empty')}
          </Button>
        </Group>
      )}
      {kept.length > 0 && (
        <Alert color="orange" variant="light" title={t('trash.kept')} withCloseButton onClose={() => setKept([])}>
          {kept.map((k) => (
            <Text size="sm" key={`${k.type}:${k.id}`}>
              {t('trash.keptRow', { name: k.name ?? t('trash.noName'), reason: k.reason })}
            </Text>
          ))}
        </Alert>
      )}
      {!trash.data && trash.error && <LoadError error={trash.error} retry={() => trash.refetch()} />}
      {trash.data && count === 0 && (
        <Text size="sm" c="dimmed">
          {t('trash.isEmpty')}
        </Text>
      )}
      {trash.data && count > 0 && (
        <Table>
          <Table.Tbody>
            {trash.data.map((entry) => (
              <Table.Tr key={`${entry.type}:${entry.id}`}>
                <Table.Td>
                  <Text size="sm">{entry.name ?? t('trash.noName')}</Text>
                  <Text size="xs" c="dimmed">
                    {t('trash.row', {
                      type: TYPE_LABELS[entry.type] ?? entry.type.replace(/_/g, ' '),
                      children: entry.childCount ? t('trash.childItems', { count: entry.childCount }) : '',
                      date: new Date(entry.deletedAt).toLocaleDateString(),
                    })}
                  </Text>
                </Table.Td>
                <Table.Td w={isOwner ? 220 : 100}>
                  <Group gap="xs" wrap="nowrap" justify="flex-end">
                    {canEdit && (
                      <Button size="xs" variant="default" onClick={() => restore(entry)}>
                        {t('trash.restore')}
                      </Button>
                    )}
                    {isOwner && (
                      <Button size="xs" variant="subtle" color="red" onClick={() => setConfirm(entry)}>
                        {t('trash.deleteForever')}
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
        title={confirm === 'all' ? t('trash.confirmEmpty') : t('trash.confirmDelete')}
      >
        <Stack>
          <Text size="sm">
            {confirm === 'all'
              ? t('trash.emptyBody', { count })
              : confirm
                ? t('trash.deleteBody', { name: confirm.name ?? t('trash.noName') })
                : ''}
          </Text>
          <Text size="sm" fw={600}>
            {t('trash.noUndo')}
          </Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setConfirm(null)}>
              {t('common:cancel')}
            </Button>
            <Button color="red" loading={busy} onClick={purge}>
              {confirm === 'all' ? t('trash.empty') : t('trash.deleteForever')}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Section>
  );
}
