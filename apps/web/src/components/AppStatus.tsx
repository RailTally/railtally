// Small notices about the app itself (decided 2026-11-27): a "New version available" bar
// with a Reload button, an offline banner, and the "Install on this device" dialog.

import { Alert, Button, Group, List, Modal, Stack, Text } from '@mantine/core';
import { useNetwork } from '@mantine/hooks';
import { IconDownload, IconRefresh, IconWifiOff } from '@tabler/icons-react';
import { Trans, useTranslation } from 'react-i18next';
import { applyUpdate, isIos, useUpdateWaiting } from '../lib/pwa.ts';

export function AppStatus() {
  const { t } = useTranslation('app');
  const update = useUpdateWaiting();
  const { online } = useNetwork();
  if (!update && online) return null;
  return (
    <Stack gap={6} mb="sm">
      {!online && (
        <Alert color="gray" variant="light" icon={<IconWifiOff size={18} />} py={6}>
          {t('offline')}
        </Alert>
      )}
      {update && (
        <Alert color="rtgreen" variant="light" icon={<IconRefresh size={18} />} py={6}>
          <Group justify="space-between" gap="xs">
            <Text size="sm">{t('update')}</Text>
            <Button size="xs" onClick={applyUpdate}>
              {t('reload')}
            </Button>
          </Group>
        </Alert>
      )}
    </Stack>
  );
}

/** Install steps for browsers without an install prompt (iPhone Safari, Firefox...). */
export function InstallHelp({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  const { t } = useTranslation('app');
  return (
    <Modal opened={opened} onClose={onClose} title={t('installTitle')}>
      <Stack>
        {isIos() ? (
          <List type="ordered" spacing="xs" size="sm">
            <List.Item>{t('iosStep1')}</List.Item>
            <List.Item>{t('iosStep2')}</List.Item>
            <List.Item>{t('iosStep3')}</List.Item>
          </List>
        ) : (
          <Text size="sm">
            <Trans
              t={t}
              i18nKey="installOther"
              components={{ icon: <IconDownload size={14} style={{ verticalAlign: 'middle' }} /> }}
            />
          </Text>
        )}
        <Text size="sm" c="dimmed">
          {t('installAfter')}
        </Text>
        <Group justify="flex-end">
          <Button onClick={onClose}>{t('ok')}</Button>
        </Group>
      </Stack>
    </Modal>
  );
}
