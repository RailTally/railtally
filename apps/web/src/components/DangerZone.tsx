// Settings → Danger zone (decided 2026-11-26): reset RailTally. Administrator only. Deletes
// every collection, item, photo and account and goes back to first-run setup. The user picks
// whether backups are kept (an archive of everything is written first, so it can be undone
// from Settings → Backups) or deleted too, and must type the phrase to confirm. The server
// checks the phrase as well.

import { Alert, Button, Group, Modal, Paper, Radio, Stack, Text, TextInput, Title } from '@mantine/core';
import { IconAlertTriangle } from '@tabler/icons-react';
import { useState } from 'react';
import { ApiError, api } from '../lib/api.ts';

const PHRASE = 'DELETE EVERYTHING';

export function DangerZone() {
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
      await api('/api/admin/reset', { method: 'POST', body: { keepBackups: keep === 'keep', confirm: typed } });
      // Everyone is signed out; the server is back at first-run setup.
      window.location.assign('/setup');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'The reset did not run. Check your connection.');
      setBusy(false);
    }
  };

  return (
    <Paper withBorder p="md" radius="md" style={{ borderColor: 'var(--mantine-color-red-6)' }}>
      <Title order={4} c="red.7" mb={4}>
        Danger zone
      </Title>
      <Text size="sm" c="dimmed" mb="sm">
        Only you (the administrator) see this.
      </Text>
      <Group justify="space-between" wrap="nowrap" align="flex-start">
        <div>
          <Text fw={500} size="sm">
            Reset RailTally
          </Text>
          <Text size="sm" c="dimmed">
            Deletes every collection, item, photo, receipt, list and account on this install, and starts again at the
            first-run setup.
          </Text>
        </div>
        <Button color="red" variant="outline" onClick={() => setOpen(true)} style={{ flexShrink: 0 }}>
          Reset…
        </Button>
      </Group>

      <Modal opened={open} onClose={close} title="Reset RailTally?" centered>
        <Stack>
          <Alert color="red" icon={<IconAlertTriangle size={18} />}>
            This deletes everything on this install for everyone: collections, items, photos, receipts, orders, lists
            and accounts. You will be signed out.
          </Alert>
          <Radio.Group value={keep} onChange={(v) => setKeep(v as 'keep' | 'all')} label="Backups">
            <Stack gap="xs" mt={6}>
              <Radio
                value="keep"
                label="Delete everything but keep backups"
                description="An archive of everything is saved first, and your existing archives stay. You can undo the reset from Settings → Backups after the setup."
              />
              <Radio
                value="all"
                label="Delete everything, including backups"
                description="Archives and automatic backups are deleted too. This cannot be undone."
              />
            </Stack>
          </Radio.Group>
          <TextInput
            label={`Type ${PHRASE} to confirm`}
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
              Cancel
            </Button>
            <Button color="red" disabled={typed !== PHRASE} loading={busy} onClick={reset}>
              {keep === 'keep' ? 'Reset, keep backups' : 'Reset and delete backups'}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Paper>
  );
}
