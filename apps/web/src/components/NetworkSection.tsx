// Settings → Admin → Phones and other devices: the desktop app's "Serve to my network" (roadmap
// 5.2, data-model §13 2026-12-10). Shown only in the app's own window, which is also the only
// place it can be changed. When on: the phone setup page's address as a QR code and as text, and
// RailTally's secure (HTTPS) address the phone moves to once it trusts the certificate.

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
  securePort: number | null;
  /** `url`: the phone setup page; `secureUrl`: RailTally itself, over HTTPS. */
  addresses: { address: string; adapter: string; url: string; secureUrl: string | null }[];
  certificate: { name: string; fingerprint: string; fingerprintSha1: string } | null;
  error: string | null;
  /** Step 3: phones on the tailnet at the Tailscale name, with Tailscale's certificate. */
  tailscale: {
    installed: boolean;
    running: boolean;
    httpsEnabled: boolean;
    enabled: boolean;
    name: string | null;
    url: string | null;
    pending: boolean;
    problem: 'not_installed' | 'not_connected' | 'https_off' | null;
    error: string | null;
  };
  /** This is the app's own window: only it can turn this on or off. */
  canChange: boolean;
  /** The admin can sign in with a password (devices on the network always sign in). */
  hasPassword: boolean;
}

const KEY = ['admin-network'];
const GUIDE = 'https://railtally.com/guide/start/install#phones-and-other-computers';

/** The address as a QR code, drawn as plain SVG squares (dark on white, as phone cameras expect). */
export function QrCode({ text, label }: { text: string; label: string }) {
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
  const q = useQuery({
    queryKey: KEY,
    queryFn: () => api<NetworkData>('/api/admin/network'),
    // While Tailscale's certificate is on its way (it can take a minute or two).
    // While it's on, slower: the server looks at Tailscale every minute and the address can
    // come, go or change.
    refetchInterval: (query) => {
      const ts = query.state.data?.tailscale;
      if (ts?.pending) return 3000;
      return ts?.enabled ? 15_000 : false;
    },
  });
  const [busy, setBusy] = useState(false);
  if (!q.data) return null;
  const data = q.data;

  const change = async (body: { enabled: boolean } | { tailscale: boolean }) => {
    setBusy(true);
    try {
      queryClient.setQueryData(KEY, await api<NetworkData>('/api/admin/network', { method: 'PUT', body }));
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
          onChange={(e) => void change({ enabled: e.currentTarget.checked })}
        />
        {data.enabled && data.error && (
          <Alert color="red" title={t('network.failedTitle')}>
            {t('network.failed', { error: data.error })}
          </Alert>
        )}
        {data.enabled && data.listening && !first && <Alert color="yellow">{t('network.noAddress')}</Alert>}
        {data.enabled && data.listening && !data.securePort && (
          <Alert color="yellow">{t('network.noSecurePort')}</Alert>
        )}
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
              {first.secureUrl && (
                <>
                  <Text size="sm">{t('network.secureAddress')}</Text>
                  <Text fw={700} ff="monospace">
                    {first.secureUrl}
                  </Text>
                </>
              )}
              {data.certificate && (
                <Alert color="blue" title={t('network.checkTitle')}>
                  <Stack gap={4}>
                    <Text size="sm">{t('network.certificate', { name: data.certificate.name })}</Text>
                    <Text size="sm">{t('network.fingerprint')}</Text>
                    <Text ff="monospace" size="sm" fw={700} style={{ wordBreak: 'break-all' }}>
                      {data.certificate.fingerprint}
                    </Text>
                    <Text size="xs">{t('network.fingerprintSha1')}</Text>
                    <Text ff="monospace" size="xs" style={{ wordBreak: 'break-all' }}>
                      {data.certificate.fingerprintSha1}
                    </Text>
                  </Stack>
                </Alert>
              )}
              <Text size="sm" c="dimmed">
                {t('network.signIn')}
              </Text>
              <Text size="sm" c="dimmed">
                {t('network.firewall')}{' '}
                <Anchor href={GUIDE} target="_blank" size="sm">
                  {t('network.guide')}
                </Anchor>
              </Text>
            </Stack>
          </Group>
        )}
        {data.enabled && data.listening && data.securePort && (
          <TailscaleBlock data={data} busy={busy} change={change} />
        )}
      </Stack>
    </Paper>
  );
}

const TAILSCALE_HTTPS = 'https://tailscale.com/kb/1153/enabling-https';

/** Step 3: phones on the tailnet skip the certificate setup. Shown only when Tailscale is here. */
function TailscaleBlock({
  data,
  busy,
  change,
}: {
  data: NetworkData;
  busy: boolean;
  change: (body: { tailscale: boolean }) => Promise<void>;
}) {
  const { t } = useTranslation('settings');
  const ts = data.tailscale;
  // Still shown when it's on, so the choice can be undone after uninstalling Tailscale.
  if (!ts.installed && !ts.enabled) return null;
  return (
    <Stack gap="xs">
      <Title order={5}>{t('network.tailscale.title')}</Title>
      {!ts.running && !ts.enabled && (
        <Text size="sm" c="dimmed">
          {t('network.tailscale.notConnected')}
        </Text>
      )}
      {ts.running && !ts.httpsEnabled && !ts.enabled && (
        <Text size="sm" c="dimmed">
          {t('network.tailscale.httpsOff')}{' '}
          <Anchor href={TAILSCALE_HTTPS} target="_blank" size="sm">
            {t('network.tailscale.howTo')}
          </Anchor>
        </Text>
      )}
      {/* Once on, the switch stays, whatever Tailscale says, so it can always be turned off. */}
      {((ts.running && ts.httpsEnabled) || ts.enabled) && (
        <Switch
          label={t('network.tailscale.switch', { name: ts.name ?? t('network.tailscale.thisComputer') })}
          description={t('network.tailscale.publicLog')}
          checked={ts.enabled}
          disabled={busy || !data.canChange}
          onChange={(e) => void change({ tailscale: e.currentTarget.checked })}
        />
      )}
      {ts.enabled && ts.pending && <Text size="sm">{t('network.tailscale.pending')}</Text>}
      {ts.enabled && !ts.pending && ts.problem && (
        <Alert color="yellow">
          {ts.problem === 'not_installed'
            ? t('network.tailscale.notInstalled')
            : ts.problem === 'not_connected'
              ? t('network.tailscale.notConnected')
              : t('network.tailscale.httpsOff')}{' '}
          {ts.problem === 'https_off' && (
            <Anchor href={TAILSCALE_HTTPS} target="_blank" size="sm">
              {t('network.tailscale.howTo')}
            </Anchor>
          )}
        </Alert>
      )}
      {ts.enabled && ts.error && (
        <Alert color="red" title={t('network.tailscale.failedTitle')}>
          {ts.error}
        </Alert>
      )}
      {ts.url && (
        <Group align="flex-start" gap="lg" wrap="wrap">
          <QrCode text={ts.url} label={t('network.qrLabel', { url: ts.url })} />
          <Stack gap={6} style={{ flex: 1, minWidth: 220 }}>
            <Text size="sm">{t('network.tailscale.open')}</Text>
            <Text fw={700} ff="monospace">
              {ts.url}
            </Text>
          </Stack>
        </Group>
      )}
    </Stack>
  );
}
