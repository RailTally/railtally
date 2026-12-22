// The frame around every screen (layout decided 2026-11-24):
//  - header: logo, "New item", collection switcher, account menu
//  - sidebar (desktop): All items, one entry per category (minus the ones hidden in
//    Settings), then Lists, Locations, Settings
//  - tab bar (phones): Home, Items, Add, Show, More (decided 2026-11-27); More opens a sheet
//    from the bottom with the categories and tools. The sidebar scrolls on its own (short
//    screens, e.g. a phone in landscape).

import {
  AppShell,
  Avatar,
  Button,
  Divider,
  Drawer,
  Group,
  type MantineColorScheme,
  Menu,
  ScrollArea,
  SegmentedControl,
  Select,
  SimpleGrid,
  Text,
  UnstyledButton,
  useMantineColorScheme,
} from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { CATEGORIES } from '@railtally/shared';
import {
  IconBolt,
  IconBuildingStore,
  IconBuildingWarehouse,
  IconCar,
  IconChartBar,
  IconClipboardCheck,
  IconDeviceMobile,
  IconDots,
  IconFileImport,
  IconFolderPlus,
  IconHome,
  IconHomeStats,
  IconLayoutGrid,
  IconList,
  IconListNumbers,
  IconLogout,
  IconMapPin,
  IconPlus,
  IconReceipt,
  IconSettings,
  IconShieldCheck,
  IconTool,
  IconTrack,
  IconTrain,
  IconTrees,
  IconUsers,
  type TablerIcon,
} from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { Suspense, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, NavLink, Outlet, useNavigate, useParams } from 'react-router';
import { api } from '../lib/api.ts';
import { rememberCollection, type User, useAuthStatus, useCollections } from '../lib/auth.ts';
import { CATEGORY_PLURALS, CATEGORY_SLUGS, ROLE_LABELS } from '../lib/labels.ts';
import { isInstalled, promptInstall, useInstallPrompt } from '../lib/pwa.ts';
import { type Category, useSettings } from '../lib/queries.ts';
import { NotFoundPage } from '../pages/NotFoundPage.tsx';
import { AppStatus, InstallHelp } from './AppStatus.tsx';
import { DemoBanner, useDemoSandbox } from './Demo.tsx';
import { IconBoxcar } from './icons.ts';
import { Loading } from './Loading.tsx';
import { LogoMark } from './Logo.tsx';
import { NewCollectionModal } from './NewCollectionModal.tsx';
import classes from './Shell.module.css';
import { useOfflineRefresh } from './ShowPrepCard.tsx';
import { useOutbox } from './ShowPurchases.tsx';
import { useSignOut } from './SignOut.tsx';
import { UpdateNotice } from './UpdateNotice.tsx';

export const CATEGORY_ICONS: Record<Category, TablerIcon> = {
  locomotive: IconTrain,
  rolling_stock: IconBoxcar,
  structure: IconHome,
  track: IconTrack,
  electronics: IconBolt,
  scenery: IconTrees,
  vehicle: IconCar,
  figure: IconUsers,
  accessory: IconTool,
};

const TOOLS = [
  { to: 'show', icon: IconBuildingStore },
  { to: 'orders', icon: IconReceipt },
  { to: 'series', icon: IconListNumbers },
  { to: 'service', icon: IconClipboardCheck },
  { to: 'insurance', icon: IconShieldCheck },
  { to: 'reports', icon: IconChartBar },
  { to: 'lists', icon: IconList },
  { to: 'locations', icon: IconMapPin },
  { to: 'import', icon: IconFileImport },
  { to: 'settings', icon: IconSettings },
] as const;

export function Shell({ user }: { user: User }) {
  const { collectionId = '' } = useParams();
  const { t } = useTranslation('shell');
  const installPrompt = useInstallPrompt();
  const desktopApp = useAuthStatus().data?.desktopApp === true;
  useOfflineRefresh(collectionId);
  // Purchases made in show mode send themselves as soon as there's a connection.
  useOutbox(collectionId);
  const { signOut, confirm: signOutConfirm, switching } = useSignOut();
  const [installHelp, setInstallHelp] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [newCollection, setNewCollection] = useState(false);
  // Demo visitors have one sandbox collection and can't make more.
  const demo = useDemoSandbox();
  // The tab bar is phone-only (48em, same as Shell.module.css); wider screens give its space back.
  const wide = useMediaQuery('(min-width: 48em)', true);
  const navigate = useNavigate();
  const collections = useCollections(true);
  const settings = useSettings(collectionId);
  // The version the server is running (not the one the page was built with).
  const version = useQuery({
    queryKey: ['version'],
    queryFn: () => api<{ version: string }>('/api/version'),
    staleTime: Number.POSITIVE_INFINITY,
  }).data?.version;
  const current = collections.data?.find((c) => c.id === collectionId);
  const hidden = settings.data?.settings['display.hidden_categories'] ?? [];
  const categories = CATEGORIES.filter((c) => !hidden.includes(c));
  const canAdd = current?.role !== 'viewer';

  useEffect(() => {
    if (current) rememberCollection(current.id);
  }, [current]);

  if (collections.data && !current) {
    return <NotFoundPage message={t('notMember')} />;
  }

  return (
    <AppShell
      header={{ height: 56 }}
      navbar={{ width: 210, breakpoint: 'sm', collapsed: { mobile: true } }}
      footer={{ height: 60, collapsed: wide, offset: !wide }}
      padding="md"
      classNames={{ footer: classes.footer, main: classes.main }}
    >
      {/* Keyboard users jump past the header and the sidebar's links (WD-16). */}
      {/* biome-ignore lint/a11y/useValidAnchor: a skip link is an in-page link; the click only moves focus without adding #main-content to the address */}
      <a
        href="#main-content"
        className={classes.skipLink}
        onClick={(e) => {
          e.preventDefault();
          document.getElementById('main-content')?.focus();
        }}
      >
        {t('skipToMain')}
      </a>
      <AppShell.Header px="md">
        <Group h="100%" justify="space-between" wrap="nowrap">
          {/* The collection's home: the dashboard. */}
          <Group
            gap="xs"
            wrap="nowrap"
            renderRoot={(props) => <Link {...props} to={`/c/${collectionId}`} aria-label={t('homeLink')} />}
            style={{ color: 'inherit', textDecoration: 'none' }}
          >
            <LogoMark />
            <Text fw={600} visibleFrom="xs">
              RailTally
            </Text>
          </Group>
          <Group gap="sm" wrap="nowrap">
            {canAdd && (
              <Button size="xs" leftSection={<IconPlus size={14} />} component={Link} to="items/new" visibleFrom="sm">
                {t('newItem')}
              </Button>
            )}
            {(collections.data?.length ?? 0) > 1 ? (
              <Select
                aria-label={t('collection')}
                size="xs"
                w={180}
                leftSection={<IconBuildingWarehouse size={14} />}
                data={(collections.data ?? []).map((c) => ({ value: c.id, label: c.name }))}
                value={collectionId}
                allowDeselect={false}
                onChange={(id) => id && navigate(`/c/${id}/items`)}
              />
            ) : (
              <Text size="sm" c="dimmed" visibleFrom="md">
                {current?.name}
              </Text>
            )}
            <Menu position="bottom-end" withinPortal>
              <Menu.Target>
                <UnstyledButton aria-label={t('account')}>
                  <Avatar size="sm" color="rtgreen" name={user.displayName} />
                </UnstyledButton>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Label>{user.displayName}</Menu.Label>
                {current && <Menu.Label>{t('role', { role: ROLE_LABELS[current.role] })}</Menu.Label>}
                <Menu.Divider />
                <Menu.Label>{t('appearance')}</Menu.Label>
                <AppearanceSwitch />
                <Menu.Divider />
                <Menu.Item
                  leftSection={<IconFolderPlus size={14} />}
                  onClick={() => setNewCollection(true)}
                  disabled={Boolean(demo)}
                  rightSection={
                    demo ? (
                      <Text size="xs" c="dimmed">
                        {t('newCollectionDemo')}
                      </Text>
                    ) : undefined
                  }
                >
                  {t('newCollection')}
                </Menu.Item>
                {!isInstalled() && !desktopApp && (
                  <Menu.Item
                    leftSection={<IconDeviceMobile size={14} />}
                    onClick={async () => {
                      // The browser's own prompt where there is one, else the steps.
                      if (!(installPrompt && (await promptInstall()))) setInstallHelp(!installPrompt);
                    }}
                  >
                    {t('install')}
                  </Menu.Item>
                )}
                <Menu.Item leftSection={<IconLogout size={14} />} onClick={signOut}>
                  {switching ? t('switchAccount') : t('signOut')}
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>
          </Group>
        </Group>
      </AppShell.Header>

      <AppShell.Navbar p="xs">
        <AppShell.Section grow component={ScrollArea} type="scroll" scrollbarSize={6}>
          <NavLink to={`/c/${collectionId}`} end className={classes.link}>
            <IconHomeStats size={18} stroke={1.6} />
            <span>{t('home')}</span>
          </NavLink>
          <NavLink to="items" end className={classes.link}>
            <IconLayoutGrid size={18} stroke={1.6} />
            <span>{t('allItems')}</span>
          </NavLink>
          {categories.map((c) => {
            const Icon = CATEGORY_ICONS[c];
            return (
              <NavLink key={c} to={CATEGORY_SLUGS[c]} className={classes.link}>
                <Icon size={18} stroke={1.6} />
                <span>{CATEGORY_PLURALS[c]}</span>
              </NavLink>
            );
          })}
          <Divider my="xs" />
          {TOOLS.map((s) => (
            <NavLink key={s.to} to={s.to} className={classes.link}>
              <s.icon size={18} stroke={1.6} />
              <span>{t(`tools.${s.to}`)}</span>
            </NavLink>
          ))}
        </AppShell.Section>
        {version && (
          <AppShell.Section>
            <Text size="xs" c="dimmed" px="sm" pt={4} pb={4}>
              {t('version', { version })}
            </Text>
            <UpdateNotice isAdmin={Boolean(user.isInstanceAdmin)} desktopApp={desktopApp} />
          </AppShell.Section>
        )}
      </AppShell.Navbar>

      <AppShell.Main id="main-content" tabIndex={-1}>
        <AppStatus />
        <DemoBanner />
        {/* A page loading its own file (App.tsx) keeps the header and sidebar on screen. */}
        <Suspense fallback={<Loading />}>
          <Outlet />
        </Suspense>
      </AppShell.Main>
      <InstallHelp opened={installHelp} onClose={() => setInstallHelp(false)} />
      <NewCollectionModal
        opened={newCollection}
        onClose={() => setNewCollection(false)}
        currentId={collectionId}
        defaultCurrency={settings.data?.collection.baseCurrency ?? 'USD'}
        defaultUnits={(settings.data?.collection.units as 'imperial' | 'metric' | undefined) ?? 'imperial'}
      />

      <AppShell.Footer>
        <nav className={classes.tabs}>
          <NavLink to={`/c/${collectionId}`} end className={classes.tab}>
            <IconHomeStats size={20} stroke={1.6} />
            <span>{t('home')}</span>
          </NavLink>
          <NavLink to="items" end className={classes.tab}>
            <IconLayoutGrid size={20} stroke={1.6} />
            <span>{t('items')}</span>
          </NavLink>
          {canAdd ? (
            <NavLink to="items/new" className={classes.tab}>
              <IconPlus size={22} stroke={2} />
              <span>{t('add')}</span>
            </NavLink>
          ) : (
            <span />
          )}
          <NavLink to="show" className={classes.tab}>
            <IconBuildingStore size={20} stroke={1.6} />
            <span>{t('show')}</span>
          </NavLink>
          <UnstyledButton className={classes.tab} aria-label={t('more')} onClick={() => setMoreOpen(true)}>
            <IconDots size={20} stroke={1.6} />
            <span>{t('more')}</span>
          </UnstyledButton>
        </nav>
      </AppShell.Footer>

      <Drawer
        opened={moreOpen}
        onClose={() => setMoreOpen(false)}
        position="bottom"
        size="auto"
        title={t('more')}
        scrollAreaComponent={ScrollArea.Autosize}
        styles={{ content: { maxHeight: '85dvh', borderTopLeftRadius: 16, borderTopRightRadius: 16 } }}
      >
        <Text size="xs" fw={600} c="dimmed" tt="uppercase" mb={6}>
          {t('categories')}
        </Text>
        <SimpleGrid cols={3} spacing="xs" mb="md">
          {categories.map((c) => {
            const Icon = CATEGORY_ICONS[c];
            return (
              <SheetButton
                key={c}
                to={CATEGORY_SLUGS[c]}
                label={CATEGORY_PLURALS[c]}
                icon={Icon}
                onClick={() => setMoreOpen(false)}
              />
            );
          })}
        </SimpleGrid>
        <Text size="xs" fw={600} c="dimmed" tt="uppercase" mb={6}>
          {t('toolsHeading')}
        </Text>
        <SimpleGrid cols={3} spacing="xs">
          {TOOLS.filter((tool) => tool.to !== 'show').map((tool) => (
            <SheetButton
              key={tool.to}
              to={tool.to}
              label={t(`tools.${tool.to}`)}
              icon={tool.icon}
              onClick={() => setMoreOpen(false)}
            />
          ))}
        </SimpleGrid>
        {version && (
          <>
            <Text size="xs" c="dimmed" ta="center" mt="md">
              {t('version', { version })}
            </Text>
            <UpdateNotice isAdmin={Boolean(user.isInstanceAdmin)} desktopApp={desktopApp} centered />
          </>
        )}
      </Drawer>
      {signOutConfirm}
    </AppShell>
  );
}

/** A big tap target in the phone's More sheet. */
function SheetButton({
  to,
  label,
  icon: Icon,
  onClick,
}: {
  to: string;
  label: string;
  icon: TablerIcon;
  onClick: () => void;
}) {
  return (
    <NavLink to={to} className={classes.sheetButton} onClick={onClick}>
      <Icon size={22} stroke={1.6} />
      <span>{label}</span>
    </NavLink>
  );
}

/** Light / Dark / System, remembered per browser (Mantine stores it in localStorage). */
function AppearanceSwitch() {
  const { colorScheme, setColorScheme } = useMantineColorScheme();
  const { t } = useTranslation('shell');
  return (
    <SegmentedControl
      size="xs"
      fullWidth
      mx="xs"
      mb={4}
      aria-label={t('appearanceChoice')}
      value={colorScheme}
      onChange={(v) => setColorScheme(v as MantineColorScheme)}
      data={[
        { value: 'light', label: t('light') },
        { value: 'dark', label: t('dark') },
        { value: 'auto', label: t('system') },
      ]}
    />
  );
}
