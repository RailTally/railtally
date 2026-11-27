// Small notices about the app itself (decided 2026-11-27): a "New version available" bar
// with a Reload button, an offline banner, and the "Install on this device" dialog.

import { Alert, Button, Group, List, Modal, Stack, Text } from '@mantine/core';
import { useNetwork } from '@mantine/hooks';
import { IconDownload, IconRefresh, IconWifiOff } from '@tabler/icons-react';
import { applyUpdate, isIos, useUpdateWaiting } from '../lib/pwa.ts';

export function AppStatus() {
  const update = useUpdateWaiting();
  const { online } = useNetwork();
  if (!update && online) return null;
  return (
    <Stack gap={6} mb="sm">
      {!online && (
        <Alert color="gray" variant="light" icon={<IconWifiOff size={18} />} py={6}>
          You're offline. RailTally opens, but pages need a connection to load or save until you're back online.
        </Alert>
      )}
      {update && (
        <Alert color="rtgreen" variant="light" icon={<IconRefresh size={18} />} py={6}>
          <Group justify="space-between" gap="xs">
            <Text size="sm">A new version of RailTally is available.</Text>
            <Button size="xs" onClick={applyUpdate}>
              Reload
            </Button>
          </Group>
        </Alert>
      )}
    </Stack>
  );
}

/** Install steps for browsers without an install prompt (iPhone Safari, Firefox...). */
export function InstallHelp({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  return (
    <Modal opened={opened} onClose={onClose} title="Install RailTally on this device">
      <Stack>
        {isIos() ? (
          <List type="ordered" spacing="xs" size="sm">
            <List.Item>Open RailTally in Safari.</List.Item>
            <List.Item>Tap the Share button (the square with an arrow).</List.Item>
            <List.Item>Choose “Add to Home Screen”, then “Add”.</List.Item>
          </List>
        ) : (
          <Text size="sm">
            Use your browser's menu and choose “Install app”, “Install RailTally” or “Add to Home screen”. In Chrome and
            Edge there may also be an install icon <IconDownload size={14} style={{ verticalAlign: 'middle' }} /> in the
            address bar.
          </Text>
        )}
        <Text size="sm" c="dimmed">
          RailTally then opens from its own icon, without the browser's address bar.
        </Text>
        <Group justify="flex-end">
          <Button onClick={onClose}>OK</Button>
        </Group>
      </Stack>
    </Modal>
  );
}
