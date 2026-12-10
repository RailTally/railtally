// Settings → Admin → Sign-in (data-model §13 2026-12-10): password sign-in on or off, how long a
// sign-in lasts, and one single sign-on provider. Parts set by the server's environment
// variables are shown locked. Single sign-on can be offered only after Test sign-in worked with
// the saved details; the server refuses any change that would leave you with no way in.

import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Code,
  CopyButton,
  Group,
  NumberInput,
  Paper,
  PasswordInput,
  Select,
  Stack,
  Switch,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconCheck, IconCopy, IconLock } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { ApiError, api } from '../lib/api.ts';
import { useAuthStatus } from '../lib/auth.ts';

interface SignInData {
  fromEnv: { methods: boolean; sessionDays: boolean };
  password: boolean;
  sessionDays: number;
  envProviders: string[];
  proxySignIn: boolean;
  sso: {
    name: string;
    issuer: string;
    clientId: string;
    hasSecret: boolean;
    publicClient: boolean;
    scopes: string;
    enabled: boolean;
    tested: boolean;
  } | null;
  callbackUrl: string;
  /** Open without signing in, as this account (null = off). */
  openAs: { userId: string; displayName: string } | null;
  /** Desktop app: its own window only. Other installs: every browser that reaches the server. */
  openAsScope: 'app' | 'network';
  openAsAvailable: boolean;
}

const KEY = ['admin-sign-in'];

/** The issuer as the server stores it: a pasted discovery address is trimmed. */
const storedIssuer = (url: string) => url.trim().replace(/\/\.well-known\/openid-configuration\/?$/, '');
/** Compares issuers the way the server does, also ignoring a trailing slash. */
const issuerOf = (url: string) => storedIssuer(url).replace(/\/+$/, '');

const TESTED = {
  ok: { color: 'green', key: 'signIn.testOk' },
  in_use: { color: 'yellow', key: 'signIn.testInUse' },
  not_linked: { color: 'yellow', key: 'signIn.testNotLinked' },
  issuer: { color: 'red', key: 'signIn.testIssuer' },
  failed: { color: 'red', key: 'signIn.testFailed' },
} as const;

export function SignInSettings() {
  const { t } = useTranslation(['settings', 'common']);
  const q = useQuery({ queryKey: KEY, queryFn: () => api<SignInData>('/api/admin/sign-in') });
  const [params, setParams] = useSearchParams();

  // Back from Test sign-in: say how it went once, then tidy the address.
  const tested = params.get('ssotest');
  useEffect(() => {
    if (!tested) return;
    const outcome = TESTED[tested as keyof typeof TESTED] ?? TESTED.failed;
    notifications.show({ color: outcome.color, message: t(outcome.key), autoClose: 10_000 });
    setParams({ tab: 'admin' }, { replace: true });
  }, [tested, setParams, t]);

  if (!q.data) return null;
  return <SignInForm data={q.data} />;
}

function SignInForm({ data }: { data: SignInData }) {
  const { t } = useTranslation(['settings', 'common']);
  const queryClient = useQueryClient();
  const [password, setPassword] = useState(data.password);
  const [days, setDays] = useState<number | string>(data.sessionDays);
  const [busy, setBusy] = useState(false);
  // Start again from what the server has after a save, without touching unsaved single sign-on
  // details below (Antigravity review 2026-12-10).
  useEffect(() => {
    setPassword(data.password);
    setDays(data.sessionDays);
  }, [data.password, data.sessionDays]);

  const save = async (payload: Record<string, unknown>, done?: 'signIn.removed') => {
    setBusy(true);
    try {
      const next = await api<SignInData>('/api/admin/sign-in', { method: 'PUT', body: payload });
      queryClient.setQueryData(KEY, next);
      // The sign-in page and Account tab read these too.
      await queryClient.invalidateQueries({ queryKey: ['auth-status'] });
      await queryClient.invalidateQueries({ queryKey: ['me-sign-in'] });
      // Accounts above offers Create an account only while passwords are on.
      await queryClient.invalidateQueries({ queryKey: ['admin-accounts'] });
      // Phones and other devices below needs password sign-in on.
      await queryClient.invalidateQueries({ queryKey: ['admin-network'] });
      notifications.show({ message: t(done ?? 'signIn.saved') });
      return true;
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('common:unreachable') });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const basicsChanged = password !== data.password || Number(days) !== data.sessionDays;
  const saveBasics = () =>
    save({
      ...(data.fromEnv.methods || password === data.password ? {} : { password }),
      ...(data.fromEnv.sessionDays || Number(days) === data.sessionDays ? {} : { sessionDays: Number(days) }),
    });

  const onNow = [
    ...(data.password ? [t('signIn.passwords')] : []),
    ...data.envProviders,
    ...(data.proxySignIn ? [t('signIn.proxy')] : []),
  ].join(', ');

  return (
    <Paper withBorder p="md" radius="md">
      <Stack gap="sm">
        <div>
          <Title order={4}>{t('signIn.title')}</Title>
          <Text size="sm" c="dimmed">
            {t('signIn.hint')}
          </Text>
        </div>

        {data.fromEnv.methods ? (
          <Alert icon={<IconLock size={18} />} color="gray">
            <Text size="sm">{t('signIn.fromEnv')}</Text>
            <Text size="sm" mt={4}>
              {t('signIn.on', { methods: onNow })}
            </Text>
          </Alert>
        ) : (
          <Switch
            label={t('signIn.password')}
            description={t('signIn.passwordHint')}
            checked={password}
            onChange={(e) => setPassword(e.currentTarget.checked)}
          />
        )}

        <NumberInput
          maw={360}
          label={t('signIn.days')}
          description={data.fromEnv.sessionDays ? t('signIn.daysFromEnv') : t('signIn.daysHint')}
          suffix={t('signIn.daysSuffix')}
          min={1}
          max={365}
          allowDecimal={false}
          value={days}
          onChange={setDays}
          disabled={data.fromEnv.sessionDays}
        />
        {basicsChanged && (
          <Group>
            <Button onClick={saveBasics} loading={busy} disabled={!Number(days)}>
              {t('common:save')}
            </Button>
          </Group>
        )}

        {!data.fromEnv.methods && <SsoForm key={JSON.stringify(data.sso)} data={data} busy={busy} save={save} />}

        {data.openAsAvailable && <OpenAsForm data={data} busy={busy} save={save} />}
      </Stack>
    </Paper>
  );
}

/**
 * Open without signing in (Ben, 2026-12-10): on the desktop app only in its own window; on a
 * server, for everyone who can reach it, so it comes with a warning and the advice to keep a
 * password.
 */
function OpenAsForm({
  data,
  busy,
  save,
}: {
  data: SignInData;
  busy: boolean;
  save: (payload: Record<string, unknown>) => Promise<boolean>;
}) {
  const { t } = useTranslation(['settings', 'common']);
  const accounts = useQuery({
    queryKey: ['admin-accounts'],
    queryFn: () =>
      api<{ accounts: { id: string; displayName: string; disabledAt: number | null }[] }>('/api/admin/accounts'),
  });
  // Off: your own account is suggested.
  const me = useAuthStatus().data?.user?.id ?? null;
  const [chosen, setChosen] = useState<string | null>(data.openAs?.userId ?? me);
  useEffect(() => setChosen(data.openAs?.userId ?? me), [data.openAs?.userId, me]);
  const app = data.openAsScope === 'app';
  const options = (accounts.data?.accounts ?? [])
    .filter((a) => a.disabledAt === null)
    .map((a) => ({ value: a.id, label: a.displayName }));

  return (
    <Stack gap="xs" mt="sm">
      <Title order={5}>{t('signIn.openAs.title')}</Title>
      <Text size="sm" c="dimmed">
        {app ? t('signIn.openAs.hintApp') : t('signIn.openAs.hintNetwork')}
      </Text>
      {!app && (
        <Alert color="yellow" variant="light">
          <Text size="sm">{t('signIn.openAs.warning')}</Text>
        </Alert>
      )}
      <Switch
        label={t('signIn.openAs.label')}
        checked={data.openAs !== null}
        disabled={busy || (data.openAs === null && !chosen)}
        onChange={(e) => void save({ openAs: e.currentTarget.checked ? chosen : null })}
      />
      <Select
        maw={360}
        label={t('signIn.openAs.account')}
        description={t('signIn.openAs.accountHint')}
        data={options}
        value={chosen}
        allowDeselect={false}
        onChange={(v) => {
          setChosen(v);
          // Back to what's saved if the server refuses it.
          if (v && data.openAs && v !== data.openAs.userId) {
            void save({ openAs: v }).then((ok) => {
              if (!ok) setChosen(data.openAs?.userId ?? me);
            });
          }
        }}
      />
    </Stack>
  );
}

function SsoForm({
  data,
  busy,
  save,
}: {
  data: SignInData;
  busy: boolean;
  save: (payload: Record<string, unknown>, done?: 'signIn.removed') => Promise<boolean>;
}) {
  const { t } = useTranslation(['settings', 'common']);
  const sso = data.sso;
  const [open, setOpen] = useState(sso !== null);
  const [name, setName] = useState(sso?.name ?? '');
  const [issuer, setIssuer] = useState(sso?.issuer ?? '');
  const [clientId, setClientId] = useState(sso?.clientId ?? '');
  const [secret, setSecret] = useState('');
  const [publicClient, setPublicClient] = useState(sso?.publicClient ?? false);
  const [testing, setTesting] = useState(false);

  // Changes that need a new test (the button name doesn't).
  const detailsChanged =
    !sso ||
    storedIssuer(issuer) !== sso.issuer ||
    clientId.trim() !== sso.clientId ||
    secret !== '' ||
    publicClient !== sso.publicClient;
  const dirty = detailsChanged || (sso !== null && name.trim() !== sso.name);
  // The saved secret only carries over for the same client at the same provider.
  const secretKept =
    sso !== null && sso.hasSecret && issuerOf(issuer) === issuerOf(sso.issuer) && clientId.trim() === sso.clientId;
  const complete =
    name.trim() !== '' &&
    issuer.trim() !== '' &&
    clientId.trim() !== '' &&
    (publicClient || secret !== '' || secretKept);

  const saveDetails = () =>
    save({
      sso: {
        name: name.trim(),
        issuer: issuer.trim(),
        clientId: clientId.trim(),
        ...(secret ? { clientSecret: secret } : {}),
        publicClient,
      },
      // New details need a new test, so offering it stops until then.
      ...(sso?.enabled && detailsChanged ? { ssoEnabled: false } : {}),
    });

  const test = async () => {
    setTesting(true);
    try {
      const { redirectTo } = await api<{ redirectTo: string }>('/api/admin/sign-in/test', {
        method: 'POST',
        // Come back to this page (it lives under the collection's address).
        body: { returnTo: `${window.location.pathname}?tab=admin` },
      });
      window.location.assign(redirectTo);
    } catch (err) {
      setTesting(false);
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('common:unreachable') });
    }
  };

  return (
    <Stack gap="sm" mt="sm">
      <div>
        <Group gap="xs">
          <Title order={5}>{t('signIn.sso')}</Title>
          {sso && (
            <Badge color={sso.tested ? 'green' : 'gray'} variant="light">
              {sso.tested ? t('signIn.tested') : t('signIn.notTested')}
            </Badge>
          )}
        </Group>
        <Text size="sm" c="dimmed">
          {t('signIn.ssoHint')}
        </Text>
      </div>

      {!open ? (
        <Group>
          <Button variant="light" onClick={() => setOpen(true)}>
            {t('signIn.setUp')}
          </Button>
        </Group>
      ) : (
        <>
          <TextInput
            label={t('signIn.name')}
            description={t('signIn.nameHint')}
            placeholder={t('signIn.namePlaceholder')}
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
            maxLength={60}
          />
          <TextInput
            label={t('signIn.issuer')}
            description={t('signIn.issuerHint')}
            value={issuer}
            onChange={(e) => setIssuer(e.currentTarget.value)}
            maxLength={500}
          />
          <TextInput
            label={t('signIn.clientId')}
            value={clientId}
            onChange={(e) => setClientId(e.currentTarget.value)}
            maxLength={300}
          />
          <Checkbox
            label={t('signIn.publicClient')}
            checked={publicClient}
            onChange={(e) => setPublicClient(e.currentTarget.checked)}
          />
          {!publicClient && (
            <PasswordInput
              label={t('signIn.clientSecret')}
              placeholder={secretKept ? t('signIn.secretKept') : undefined}
              value={secret}
              onChange={(e) => setSecret(e.currentTarget.value)}
              autoComplete="off"
            />
          )}
          <div>
            <Text size="sm">{t('signIn.redirect')}</Text>
            <Group gap={4}>
              <Code>{data.callbackUrl}</Code>
              <CopyButton value={data.callbackUrl}>
                {({ copied, copy }) => (
                  <Button size="compact-xs" variant="subtle" onClick={copy} aria-label={t('signIn.copy')}>
                    {copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
                  </Button>
                )}
              </CopyButton>
            </Group>
          </div>
          {sso?.enabled && detailsChanged && (
            <Text size="sm" c="orange">
              {t('signIn.detailsTurnOff')}
            </Text>
          )}
          <Group>
            <Button onClick={saveDetails} loading={busy} disabled={!dirty || !complete}>
              {t('signIn.saveDetails')}
            </Button>
            <Button variant="light" onClick={test} loading={testing} disabled={!sso || dirty}>
              {t('signIn.test')}
            </Button>
            {sso && (
              <Button
                variant="subtle"
                color="red"
                onClick={() => save({ sso: null }, 'signIn.removed')}
                disabled={busy}
              >
                {t('signIn.remove')}
              </Button>
            )}
          </Group>
          <Text size="xs" c="dimmed">
            {sso && dirty ? t('signIn.testDirty') : t('signIn.testHint')}
          </Text>
          {sso && (
            <Switch
              label={t('signIn.offer')}
              description={sso.tested ? undefined : t('signIn.offerNeedsTest')}
              checked={sso.enabled}
              disabled={busy || (!sso.tested && !sso.enabled)}
              onChange={(e) => save({ ssoEnabled: e.currentTarget.checked })}
            />
          )}
        </>
      )}
    </Stack>
  );
}
