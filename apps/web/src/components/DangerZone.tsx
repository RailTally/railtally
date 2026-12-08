// Settings → Danger zone (decided 2026-11-26): reset RailTally. Administrator only. Deletes
// every collection, item, photo and account and goes back to first-run setup. The user picks
// whether backups are kept (an archive of everything is written first, so it can be undone
// from Settings → Backups) or deleted too, and must type the phrase to confirm. The server
// checks the phrase as well.

import { Alert, Button, Group, Modal, Paper, Radio, Stack, Text, TextInput, Title } from '@mantine/core';
import { IconAlertTriangle } from '@tabler/icons-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, api } from '../lib/api.ts';

// The server checks this exact phrase, so it stays the same in every language.
const PHRASE = 'DELETE EVERYTHING';

export function DangerZone() {
  const { t } = useTranslation(['settings', 'common']);
  const [open, setOpen] = useState(false);
  const [keep, setKeep] = useState<'keep' | 'all'>('keep');
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = () => {
    setOpen(false);
    setTyped('');
    setKeep('keep');
    setError(null);
  };

  const reset = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('/api/admin/reset', {
        method: 'POST',
        body: { keepBackups: keep === 'keep', confirm: typed },
        timeoutMs: null,
      });
      // Everyone is signed out; the server is back at first-run setup.
      window.location.assign('/setup');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('danger.failed'));
      setBusy(false);
    }
  };

  return (
    <Paper withBorder p="md" radius="md" style={{ borderColor: 'var(--mantine-color-red-6)' }}>
      <Title order={4} c="red.7" mb={4}>
        {t('danger.title')}
      </Title>
      <Text size="sm" c="dimmed" mb="sm">
        {t('danger.adminOnly')}
      </Text>
      <Group justify="space-between" wrap="nowrap" align="flex-start">
        <div>
          <Text fw={500} size="sm">
            {t('danger.reset')}
          </Text>
          <Text size="sm" c="dimmed">
            {t('danger.resetHint')}
          </Text>
        </div>
        <Button color="red" variant="outline" onClick={() => setOpen(true)} style={{ flexShrink: 0 }}>
          {t('danger.resetButton')}
        </Button>
      </Group>

      <Modal opened={open} onClose={close} title={t('danger.confirmTitle')} centered>
        <Stack>
          <Alert color="red" icon={<IconAlertTriangle size={18} />}>
            {t('danger.warning')}
          </Alert>
          <Radio.Group value={keep} onChange={(v) => setKeep(v as 'keep' | 'all')} label={t('danger.backups')}>
            <Stack gap="xs" mt={6}>
              <Radio value="keep" label={t('danger.keep')} description={t('danger.keepHint')} />
              <Radio value="all" label={t('danger.all')} description={t('danger.allHint')} />
            </Stack>
          </Radio.Group>
          <TextInput
            label={t('danger.typeToConfirm', { phrase: PHRASE })}
            value={typed}
            onChange={(e) => setTyped(e.currentTarget.value)}
            autoComplete="off"
          />
          {error && (
            <Text c="red" size="sm">
              {error}
            </Text>
          )}
          <Group justify="flex-end">
            <Button variant="default" onClick={close}>
              {t('common:cancel')}
            </Button>
            <Button color="red" disabled={typed !== PHRASE} loading={busy} onClick={reset}>
              {keep === 'keep' ? t('danger.doKeep') : t('danger.doAll')}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Paper>
  );
}
