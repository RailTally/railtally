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
  IconChartBar,
  IconDeviceMobile,
  IconDots,
  IconFileImport,
  IconFolderPlus,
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
import { NewCollectionModal } from './NewCollectionModal.tsx';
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
  const [moreOpen, setMoreOpen] = useState(false);
  const [newCollection, setNewCollection] = useState(false);
  // The tab bar is phone-only (48em, same as Shell.module.css); wider screens give its space back.
  const wide = useMediaQuery('(min-width: 48em)', true);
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
      footer={{ height: 60, collapsed: wide, offset: !wide }}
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
                <Menu.Item leftSection={<IconFolderPlus size={14} />} onClick={() => setNewCollection(true)}>
                  New collection…
                </Menu.Item>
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
        <AppShell.Section grow component={ScrollArea} type="scroll" scrollbarSize={6}>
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
        </AppShell.Section>
        {version && (
          <AppShell.Section>
            <Text size="xs" c="dimmed" px="sm" pt={4} pb={4}>
              RailTally {version}
            </Text>
          </AppShell.Section>
        )}
      </AppShell.Navbar>

      <AppShell.Main>
        <AppStatus />
        <Outlet />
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
            <span>Home</span>
          </NavLink>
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
          <NavLink to="show" className={classes.tab}>
            <IconBuildingStore size={20} stroke={1.6} />
            <span>Show</span>
          </NavLink>
          <UnstyledButton className={classes.tab} aria-label="More" onClick={() => setMoreOpen(true)}>
            <IconDots size={20} stroke={1.6} />
            <span>More</span>
          </UnstyledButton>
        </nav>
      </AppShell.Footer>

      <Drawer
        opened={moreOpen}
        onClose={() => setMoreOpen(false)}
        position="bottom"
        size="auto"
        title="More"
        scrollAreaComponent={ScrollArea.Autosize}
        styles={{ content: { maxHeight: '85dvh', borderTopLeftRadius: 16, borderTopRightRadius: 16 } }}
      >
        <Text size="xs" fw={600} c="dimmed" tt="uppercase" mb={6}>
          Categories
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
          Tools
        </Text>
        <SimpleGrid cols={3} spacing="xs">
          {TOOLS.filter((t) => t.to !== 'show').map((t) => (
            <SheetButton key={t.to} to={t.to} label={t.label} icon={t.icon} onClick={() => setMoreOpen(false)} />
          ))}
        </SimpleGrid>
        {version && (
          <Text size="xs" c="dimmed" ta="center" mt="md">
            RailTally {version}
          </Text>
        )}
      </Drawer>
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
