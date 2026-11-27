// The frame around every screen (layout decided 2026-11-24):
//  - header: logo, "New item", collection switcher, account menu
//  - sidebar (desktop): All items, one entry per category (minus the ones hidden in
//    Settings), then Lists, Locations, Settings
//  - tab bar (phones): Items, Add, Track, More

import {
  AppShell,
  Avatar,
  Button,
  Divider,
  Group,
  type MantineColorScheme,
  Menu,
  SegmentedControl,
  Select,
  Text,
  UnstyledButton,
  useMantineColorScheme,
} from '@mantine/core';
import { CATEGORIES } from '@railtally/shared';
import {
  IconBolt,
  IconBuildingStore,
  IconBuildingWarehouse,
  IconChartBar,
  IconDeviceMobile,
  IconDots,
  IconFileImport,
  IconHome,
  IconHomeStats,
  IconLayoutGrid,
  IconList,
  IconLogout,
  IconMapPin,
  IconPlus,
  IconReceipt,
  IconSettings,
  IconShieldCheck,
  IconTrack,
  IconTrain,
  IconTrees,
  type TablerIcon,
} from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useNavigate, useParams } from 'react-router';
import { api } from '../lib/api.ts';
import { forgetOfflineSignIn, rememberCollection, type User, useCollections } from '../lib/auth.ts';
import { CATEGORY_PLURALS, CATEGORY_SLUGS } from '../lib/labels.ts';
import { isInstalled, promptInstall, useInstallPrompt } from '../lib/pwa.ts';
import { type Category, useSettings } from '../lib/queries.ts';
import { NotFoundPage } from '../pages/NotFoundPage.tsx';
import { AppStatus, InstallHelp } from './AppStatus.tsx';
import { IconBoxcar } from './icons.ts';
import { LogoMark } from './Logo.tsx';
import classes from './Shell.module.css';
import { useOfflineRefresh } from './ShowPrepCard.tsx';
import { useOutbox } from './ShowPurchases.tsx';

export const CATEGORY_ICONS: Record<Category, TablerIcon> = {
  locomotive: IconTrain,
  rolling_stock: IconBoxcar,
  structure: IconHome,
  track: IconTrack,
  electronics: IconBolt,
  accessory: IconTrees,
};

const TOOLS = [
  { to: 'show', label: 'Show mode', icon: IconBuildingStore },
  { to: 'orders', label: 'Orders', icon: IconReceipt },
  { to: 'insurance', label: 'Insurance', icon: IconShieldCheck },
  { to: 'reports', label: 'Reports', icon: IconChartBar },
  { to: 'lists', label: 'Lists', icon: IconList },
  { to: 'locations', label: 'Locations', icon: IconMapPin },
  { to: 'import', label: 'Import', icon: IconFileImport },
  { to: 'settings', label: 'Settings', icon: IconSettings },
] as const;

export function Shell({ user }: { user: User }) {
  const { collectionId = '' } = useParams();
  const installPrompt = useInstallPrompt();
  useOfflineRefresh(collectionId);
  // Purchases made in show mode send themselves as soon as there's a connection.
  useOutbox(collectionId);
  const [installHelp, setInstallHelp] = useState(false);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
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
    return <NotFoundPage message="That collection doesn't exist, or you're not a member." />;
  }

  const logout = async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
    forgetOfflineSignIn();
    queryClient.clear();
    window.location.assign('/');
  };

  return (
    <AppShell
      header={{ height: 56 }}
      navbar={{ width: 210, breakpoint: 'sm', collapsed: { mobile: true } }}
      footer={{ height: 60 }}
      padding="md"
      classNames={{ footer: classes.footer, main: classes.main }}
    >
      <AppShell.Header px="md">
        <Group h="100%" justify="space-between" wrap="nowrap">
          {/* The collection's home: the dashboard. */}
          <Group
            gap="xs"
            wrap="nowrap"
            renderRoot={(props) => <Link {...props} to={`/c/${collectionId}`} aria-label="RailTally home" />}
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
                New item
              </Button>
            )}
            {(collections.data?.length ?? 0) > 1 ? (
              <Select
                aria-label="Collection"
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
                <UnstyledButton aria-label="Account">
                  <Avatar size="sm" color="rtgreen" name={user.displayName} />
                </UnstyledButton>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Label>{user.displayName}</Menu.Label>
                {current && <Menu.Label>Role: {current.role}</Menu.Label>}
                <Menu.Divider />
                <Menu.Label>Appearance (this device)</Menu.Label>
                <AppearanceSwitch />
                <Menu.Divider />
                {!isInstalled() && (
                  <Menu.Item
                    leftSection={<IconDeviceMobile size={14} />}
                    onClick={async () => {
                      // The browser's own prompt where there is one, else the steps.
                      if (!(installPrompt && (await promptInstall()))) setInstallHelp(!installPrompt);
                    }}
                  >
                    Install on this device
                  </Menu.Item>
                )}
                <Menu.Item leftSection={<IconLogout size={14} />} onClick={logout}>
                  Sign out
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>
          </Group>
        </Group>
      </AppShell.Header>

      <AppShell.Navbar p="xs">
        <NavLink to={`/c/${collectionId}`} end className={classes.link}>
          <IconHomeStats size={18} stroke={1.6} />
          <span>Home</span>
        </NavLink>
        <NavLink to="items" end className={classes.link}>
          <IconLayoutGrid size={18} stroke={1.6} />
          <span>All items</span>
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
            <span>{s.label}</span>
          </NavLink>
        ))}
        {version && (
          <Text size="xs" c="dimmed" mt="auto" px="sm" pb={4}>
            RailTally {version}
          </Text>
        )}
      </AppShell.Navbar>

      <AppShell.Main>
        <AppStatus />
        <Outlet />
      </AppShell.Main>
      <InstallHelp opened={installHelp} onClose={() => setInstallHelp(false)} />

      <AppShell.Footer>
        <nav className={classes.tabs}>
          <NavLink to="items" end className={classes.tab}>
            <IconLayoutGrid size={20} stroke={1.6} />
            <span>Items</span>
          </NavLink>
          {canAdd ? (
            <NavLink to="items/new" className={classes.tab}>
              <IconPlus size={22} stroke={2} />
              <span>Add</span>
            </NavLink>
          ) : (
            <span />
          )}
          {categories.includes('track') ? (
            <NavLink to="track" className={classes.tab}>
              <IconTrack size={20} stroke={1.6} />
              <span>Track</span>
            </NavLink>
          ) : (
            <span />
          )}
          <Menu position="top-end" withinPortal>
            <Menu.Target>
              <UnstyledButton className={classes.tab} aria-label="More">
                <IconDots size={20} stroke={1.6} />
                <span>More</span>
              </UnstyledButton>
            </Menu.Target>
            <Menu.Dropdown>
              <Menu.Item component={Link} to={`/c/${collectionId}`} leftSection={<IconHomeStats size={16} />}>
                Home
              </Menu.Item>
              {categories
                .filter((c) => c !== 'track')
                .map((c) => {
                  const Icon = CATEGORY_ICONS[c];
                  return (
                    <Menu.Item key={c} component={Link} to={CATEGORY_SLUGS[c]} leftSection={<Icon size={16} />}>
                      {CATEGORY_PLURALS[c]}
                    </Menu.Item>
                  );
                })}
              <Menu.Divider />
              {TOOLS.map((s) => (
                <Menu.Item key={s.to} component={Link} to={s.to} leftSection={<s.icon size={16} />}>
                  {s.label}
                </Menu.Item>
              ))}
              {version && <Menu.Label>RailTally {version}</Menu.Label>}
            </Menu.Dropdown>
          </Menu>
        </nav>
      </AppShell.Footer>
    </AppShell>
  );
}

/** Light / Dark / System, remembered per browser (Mantine stores it in localStorage). */
function AppearanceSwitch() {
  const { colorScheme, setColorScheme } = useMantineColorScheme();
  return (
    <SegmentedControl
      size="xs"
      fullWidth
      mx="xs"
      mb={4}
      value={colorScheme}
      onChange={(v) => setColorScheme(v as MantineColorScheme)}
      data={[
        { value: 'light', label: 'Light' },
        { value: 'dark', label: 'Dark' },
        { value: 'auto', label: 'System' },
      ]}
    />
  );
}
