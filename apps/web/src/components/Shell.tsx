// The frame around every screen: header (logo, collection switcher, account menu), a
// sidebar on desktop and a bottom tab bar on phones (decided 2026-11-24).

import { AppShell, Avatar, Group, Menu, Select, Text, UnstyledButton } from '@mantine/core';
import {
  IconBuildingWarehouse,
  IconList,
  IconLogout,
  IconMapPin,
  IconSettings,
  IconTrack,
  IconTrain,
} from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { NavLink, Outlet, useNavigate, useParams } from 'react-router';
import { api } from '../lib/api.ts';
import { rememberCollection, type User, useCollections } from '../lib/auth.ts';
import { NotFoundPage } from '../pages/NotFoundPage.tsx';
import { LogoMark } from './Logo.tsx';
import classes from './Shell.module.css';

const SECTIONS = [
  { to: 'items', label: 'Items', icon: IconTrain },
  { to: 'track', label: 'Track', icon: IconTrack },
  { to: 'lists', label: 'Lists', icon: IconList },
  { to: 'locations', label: 'Locations', icon: IconMapPin },
  { to: 'settings', label: 'Settings', icon: IconSettings },
] as const;

export function Shell({ user }: { user: User }) {
  const { collectionId = '' } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const collections = useCollections(true);
  const current = collections.data?.find((c) => c.id === collectionId);

  useEffect(() => {
    if (current) rememberCollection(current.id);
  }, [current]);

  if (collections.data && !current) {
    return <NotFoundPage message="That collection doesn't exist, or you're not a member." />;
  }

  const logout = async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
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
          <Group gap="xs" wrap="nowrap">
            <LogoMark />
            <Text fw={600} visibleFrom="xs">
              RailTally
            </Text>
          </Group>
          <Group gap="sm" wrap="nowrap">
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
              <Text size="sm" c="dimmed" visibleFrom="sm">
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
                <Menu.Item leftSection={<IconLogout size={14} />} onClick={logout}>
                  Sign out
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>
          </Group>
        </Group>
      </AppShell.Header>

      <AppShell.Navbar p="xs">
        {SECTIONS.map((s) => (
          <NavLink key={s.to} to={s.to} className={classes.link}>
            <s.icon size={18} stroke={1.6} />
            <span>{s.label}</span>
          </NavLink>
        ))}
      </AppShell.Navbar>

      <AppShell.Main>
        <Outlet />
      </AppShell.Main>

      <AppShell.Footer>
        <nav className={classes.tabs}>
          {SECTIONS.map((s) => (
            <NavLink key={s.to} to={s.to} className={classes.tab}>
              <s.icon size={20} stroke={1.6} />
              <span>{s.label}</span>
            </NavLink>
          ))}
        </nav>
      </AppShell.Footer>
    </AppShell>
  );
}
