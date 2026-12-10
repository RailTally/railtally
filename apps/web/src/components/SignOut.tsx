// Signing out (L2 review A4). Someone else may use this browser next, so it also deletes the
// offline copies, their photos and the show-mode outbox from the device. Purchases that
// haven't been sent yet would be lost, so it asks first when there are any.

import { Button, Group, Modal, Stack, Text } from '@mantine/core';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../lib/api.ts';
import { forgetOfflineSignIn, useAuthStatus } from '../lib/auth.ts';
import { clearOfflineData, unsentCount } from '../lib/offline.ts';

/**
 * `signOut` for the button or menu item; render `confirm` next to it. When RailTally opened
 * without signing in (`switching`), there's nothing to sign out of: it goes to the sign-in page
 * so someone else can sign in as themselves (label it "Sign in as someone else").
 */
export function useSignOut() {
  const { t } = useTranslation('auth');
  const queryClient = useQueryClient();
  const switching = Boolean(useAuthStatus().data?.openedAs);
  const [unsent, setUnsent] = useState(0);
  const [busy, setBusy] = useState(false);

  const finish = async () => {
    setBusy(true);
    if (!switching) await api('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
    forgetOfflineSignIn();
    await clearOfflineData();
    queryClient.clear();
    window.location.assign(switching ? '/login' : '/');
  };

  const signOut = async () => {
    const n = await unsentCount().catch(() => 0);
    if (n > 0) setUnsent(n);
    else await finish();
  };

  const confirm = (
    <Modal opened={unsent > 0} onClose={() => setUnsent(0)} title={t('signOutUnsent.title')} centered>
      <Stack gap="md">
        <Text size="sm">{t('signOutUnsent.body', { count: unsent })}</Text>
        <Group justify="flex-end">
          <Button variant="default" onClick={() => setUnsent(0)}>
            {t('signOutUnsent.cancel')}
          </Button>
          <Button color="red" loading={busy} onClick={finish}>
            {t('signOutUnsent.confirm')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );

  return { signOut, confirm, switching };
}
