// Settings → Admin → Phones and other devices: the desktop app's "Serve to my network" (roadmap
// 5.2, data-model §13 2026-12-10). Shown only in the app's own window, which is also the only
// place it can be changed. When on: the address to open on a phone, as a QR code and as text.

import { Alert, Anchor, Badge, Group, Paper, Stack, Switch, Text, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { encode } from 'uqr';
import { ApiError, api } from '../lib/api.ts';

interface NetworkData {
  enabled: boolean;
  listening: boolean;
  port: number | null;
  addresses: { address: string; adapter: string; url: string }[];
  error: string | null;
  /** This is the app's own window: only it can turn this on or off. */
  canChange: boolean;
  /** The admin can sign in with a password (devices on the network always sign in). */
  hasPassword: boolean;
}

const KEY = ['admin-network'];
const GUIDE = 'https://railtally.com/guide/start/install#phones-and-other-computers';

/** The address as a QR code, drawn as plain SVG squares (dark on white, as phone cameras expect). */
function QrCode({ text, label }: { text: string; label: string }) {
  const qr = useMemo(() => encode(text, { ecc: 'M', border: 2 }), [text]);
  const squares = useMemo(() => {
    const out: string[] = [];
    qr.data.forEach((row, y) => {
      row.forEach((dark, x) => {
        if (dark) out.push(`M${x} ${y}h1v1h-1z`);
      });
    });
    return out.join('');
  }, [qr]);
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${qr.size} ${qr.size}`}
      width={200}
      height={200}
      shapeRendering="crispEdges"
      style={{ background: '#fff', borderRadius: 8 }}
    >
      <path d={squares} fill="#000" />
    </svg>
  );
}

export function NetworkSection() {
  const { t } = useTranslation(['settings', 'common']);
  const queryClient = useQueryClient();
  const q = useQuery({ queryKey: KEY, queryFn: () => api<NetworkData>('/api/admin/network') });
  const [busy, setBusy] = useState(false);
  if (!q.data) return null;
  const data = q.data;

  const toggle = async (enabled: boolean) => {
    setBusy(true);
    try {
      queryClient.setQueryData(KEY, await api<NetworkData>('/api/admin/network', { method: 'PUT', body: { enabled } }));
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('common:unreachable') });
    } finally {
      setBusy(false);
    }
  };

  const [first, ...others] = data.addresses;
  return (
    <Paper withBorder p="md" radius="md">
      <Stack gap="sm">
        <div>
          <Title order={4}>{t('network.title')}</Title>
          <Text size="sm" c="dimmed">
            {t('network.hint')}
          </Text>
        </div>
        {!data.hasPassword && !data.enabled && (
          <Alert color="yellow" title={t('network.passwordTitle')}>
            {t('network.passwordNeeded')}
          </Alert>
        )}
        <Switch
          label={t('network.switch')}
          checked={data.enabled}
          disabled={busy || !data.canChange || (!data.enabled && !data.hasPassword)}
          onChange={(e) => void toggle(e.currentTarget.checked)}
        />
        {data.enabled && data.error && (
          <Alert color="red" title={t('network.failedTitle')}>
            {t('network.failed', { error: data.error })}
          </Alert>
        )}
        {data.enabled && data.listening && !first && <Alert color="yellow">{t('network.noAddress')}</Alert>}
        {data.enabled && first && (
          <Group align="flex-start" gap="lg" wrap="wrap">
            <QrCode text={first.url} label={t('network.qrLabel', { url: first.url })} />
            <Stack gap={6} style={{ flex: 1, minWidth: 220 }}>
              <Text size="sm">{t('network.openOnPhone')}</Text>
              <Group gap="xs">
                <Text fw={700} ff="monospace" size="lg">
                  {first.url}
                </Text>
                <Badge variant="light">{first.adapter}</Badge>
              </Group>
              {others.length > 0 && (
                <>
                  <Text size="sm" c="dimmed">
                    {t('network.otherAddresses')}
                  </Text>
                  {others.map((a) => (
                    <Group gap="xs" key={a.url}>
                      <Text ff="monospace" size="sm">
                        {a.url}
                      </Text>
                      <Badge variant="light" color="gray">
                        {a.adapter}
                      </Badge>
                    </Group>
                  ))}
                </>
              )}
              <Text size="sm" c="dimmed">
                {t('network.signIn')}
              </Text>
              <Text size="sm" c="dimmed">
                {t('network.firewall')}
              </Text>
              <Text size="sm" c="dimmed">
                {t('network.notSecure')}{' '}
                <Anchor href={GUIDE} target="_blank" size="sm">
                  {t('network.guide')}
                </Anchor>
              </Text>
            </Stack>
          </Group>
        )}
      </Stack>
    </Paper>
  );
}
