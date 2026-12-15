// Your own account (decided 2026-11-28): change your password, and the screen someone sees
// after an administrator made their account or set a temporary password (they must pick
// their own before anything else). Ways to sign in (2026-11-29): link another provider by
// signing in with it, add or remove a password, remove a method (one that works is always
// kept). Browser logins only.

import {
  Alert,
  Badge,
  Button,
  Center,
  Group,
  Modal,
  Paper,
  PasswordInput,
  Select,
  Stack,
  Text,
  TextInput,
  Title,
  Tooltip,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { LANGUAGES, type LanguageCode } from '@railtally/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { ApiError, api } from '../lib/api.ts';
import type { User } from '../lib/auth.ts';
import { usePageTitle } from '../lib/page-title.ts';
import { usePreferences, useSavePreferences } from '../lib/queries.ts';
import { LogoMark } from './Logo.tsx';
import { announceFirstPage } from './RouteAnnouncer.tsx';
import { useSignOut } from './SignOut.tsx';

interface AccountInfo {
  user: User;
  username: string | null;
  minPasswordLength: number;
}

export const useAccountInfo = () =>
  useQuery({ queryKey: ['me-account'], queryFn: () => api<AccountInfo>('/api/me/account') });

function ChangePasswordForm({
  minLength,
  temporary,
  onDone,
}: {
  minLength: number;
  temporary: boolean;
  onDone: () => void;
}) {
  const { t } = useTranslation(['auth', 'common']);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (next.length < minLength) return setError(t('account.minLength', { count: minLength }));
    if (next !== again) return setError(t('account.noMatchNew'));
    setBusy(true);
    setError(null);
    try {
      await api('/api/me/password', { method: 'POST', body: { currentPassword: current, newPassword: next } });
      setCurrent('');
      setNext('');
      setAgain('');
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('common:unreachable'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit}>
      <Stack gap="sm">
        <PasswordInput
          label={temporary ? t('account.temporary') : t('account.current')}
          value={current}
          onChange={(e) => setCurrent(e.currentTarget.value)}
          autoComplete="current-password"
          required
        />
        <PasswordInput
          label={t('account.new')}
          description={t('account.atLeast', { count: minLength })}
          value={next}
          onChange={(e) => setNext(e.currentTarget.value)}
          autoComplete="new-password"
          required
        />
        <PasswordInput
          label={t('account.newAgain')}
          value={again}
          onChange={(e) => setAgain(e.currentTarget.value)}
          autoComplete="new-password"
          required
        />
        {error && (
          <Alert color="red" variant="light">
            {error}
          </Alert>
        )}
        <Button type="submit" loading={busy} disabled={!current || !next || !again} w="fit-content">
          {temporary ? t('account.saveContinue') : t('account.change')}
        </Button>
      </Stack>
    </form>
  );
}

/** Shown instead of the app until someone with a temporary password picks their own. */
export function PickPasswordPage({ user }: { user: User }) {
  const { t } = useTranslation('auth');
  const queryClient = useQueryClient();
  const info = useAccountInfo();
  const { signOut, confirm: signOutConfirm } = useSignOut();
  usePageTitle(t('account.pickTitle'));
  useEffect(() => announceFirstPage(), []);
  return (
    <Center mih="100vh" p="md">
      <Paper withBorder p="xl" w={380} radius="md">
        <Stack gap="md">
          <LogoMark size={40} />
          <div>
            <Title order={3}>{t('account.pickTitle')}</Title>
            <Text size="sm" c="dimmed">
              {t('account.pickBody', { name: user.displayName })}
            </Text>
          </div>
          {info.data && (
            <ChangePasswordForm
              minLength={info.data.minPasswordLength}
              temporary
              onDone={() => queryClient.invalidateQueries({ queryKey: ['auth-status'] })}
            />
          )}
          <Button variant="subtle" color="gray" onClick={signOut} w="fit-content">
            {t('account.signOut')}
          </Button>
          {signOutConfirm}
        </Stack>
      </Paper>
    </Center>
  );
}

/** Settings → Account. */
export function AccountSection() {
  const { t } = useTranslation('auth');
  const info = useAccountInfo();
  if (!info.data) return null;
  const { user, username, minPasswordLength } = info.data;
  return (
    <Paper withBorder p="md" radius="md">
      <Stack gap="sm">
        <div>
          <Title order={4}>{t('account.yours')}</Title>
          <Text size="sm" c="dimmed">
            {user.displayName}
            {username ? t('account.signsInAs', { username }) : ''}
            {user.isInstanceAdmin ? t('account.admin') : ''}
          </Text>
        </div>
        {username && (
          <>
            <Text size="sm" fw={500}>
              {t('account.change')}
            </Text>
            <Text size="xs" c="dimmed">
              {t('account.changeHint')}
            </Text>
            <ChangePasswordForm
              minLength={minPasswordLength}
              temporary={false}
              onDone={() => notifications.show({ message: t('account.changed') })}
            />
          </>
        )}
      </Stack>
    </Paper>
  );
}

interface SignInMethod {
  id: string;
  provider: 'local' | 'oidc' | 'trusted_header';
  label: string;
  detail: string;
  usable: boolean;
  createdAt: number;
  canRemove: boolean;
}

interface SignInMethods {
  methods: SignInMethod[];
  canAddPassword: boolean;
  providers: { id: string; name: string }[];
  minPasswordLength: number;
}

const LINKED = {
  ok: { color: 'green', key: 'account.linkedOk' },
  already: { color: 'blue', key: 'account.linkedAlready' },
  in_use: { color: 'red', key: 'account.linkedInUse' },
  change_password_first: { color: 'yellow', key: 'account.linkedChangePasswordFirst' },
  failed: { color: 'red', key: 'account.linkedFailed' },
} as const;

/**
 * Settings → Account → Language. Hidden while RailTally has only one language; it appears by
 * itself once a second one is added to LANGUAGES (packages/shared/src/languages.ts).
 */
export function LanguageSection() {
  const { t } = useTranslation('auth');
  const preferences = usePreferences();
  const save = useSavePreferences();
  if (LANGUAGES.length < 2 || !preferences.data) return null;
  const AUTO = 'auto';
  return (
    <Paper withBorder p="md" radius="md">
      <Stack gap="xs">
        <Title order={4}>{t('account.language')}</Title>
        <Text size="sm" c="dimmed">
          {t('account.languageHint')}
        </Text>
        <Select
          maw={320}
          aria-label={t('account.language')}
          data={[
            { value: AUTO, label: t('account.languageAuto') },
            ...LANGUAGES.map((l) => ({ value: l.code, label: l.name })),
          ]}
          value={preferences.data['display.language'] ?? AUTO}
          allowDeselect={false}
          onChange={(v) => {
            save({ 'display.language': v === AUTO || !v ? null : (v as LanguageCode) });
            notifications.show({ message: t('account.languageSaved') });
          }}
        />
      </Stack>
    </Paper>
  );
}

/** Settings → Account → Ways to sign in. */
export function SignInMethodsSection() {
  const { t } = useTranslation(['auth', 'common']);
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const q = useQuery({ queryKey: ['me-sign-in'], queryFn: () => api<SignInMethods>('/api/me/sign-in-methods') });
  const [busy, setBusy] = useState<string | null>(null);
  const [removing, setRemoving] = useState<SignInMethod | null>(null);
  const [addingPassword, setAddingPassword] = useState(false);

  // Back from linking a provider: say how it went once, then tidy the address.
  const linked = params.get('linked');
  useEffect(() => {
    if (!linked) return;
    const outcome = LINKED[linked as keyof typeof LINKED] ?? LINKED.failed;
    notifications.show({ color: outcome.color, message: t(outcome.key), autoClose: 8000 });
    setParams({ tab: 'account' }, { replace: true });
  }, [linked, setParams, t]);

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['me-sign-in'] });
    queryClient.invalidateQueries({ queryKey: ['me-account'] });
  };
  const fail = (err: unknown) =>
    notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('common:unreachable') });

  const link = async (providerId: string) => {
    setBusy(providerId);
    try {
      const r = await api<{ redirectTo: string }>(`/api/me/sign-in-methods/oidc/${providerId}`, {
        method: 'POST',
        body: { returnTo: `${window.location.pathname}?tab=account` },
      });
      window.location.assign(r.redirectTo);
    } catch (err) {
      fail(err);
      setBusy(null);
    }
  };

  const remove = async (m: SignInMethod) => {
    setBusy(m.id);
    try {
      await api(`/api/me/sign-in-methods/${m.id}`, { method: 'DELETE' });
      notifications.show({ message: t('account.removed', { method: m.label }) });
      refresh();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
      setRemoving(null);
    }
  };

  if (!q.data) return null;
  const { methods, providers, canAddPassword, minPasswordLength } = q.data;
  return (
    <Paper withBorder p="md" radius="md">
      <Stack gap="sm">
        <div>
          <Title order={4}>{t('account.waysTitle')}</Title>
          <Text size="sm" c="dimmed">
            {t('account.waysHint')}
          </Text>
        </div>
        {methods.map((m) => (
          <Group key={m.id} justify="space-between" wrap="nowrap" gap="sm">
            <div style={{ minWidth: 0 }}>
              <Group gap="xs">
                <Text size="sm" fw={500}>
                  {m.label}
                </Text>
                {!m.usable && (
                  <Badge size="xs" color="gray" variant="light">
                    {t('account.notAvailable')}
                  </Badge>
                )}
              </Group>
              <Text size="xs" c="dimmed" truncate>
                {t('account.added', {
                  detail: m.detail,
                  date: new Date(m.createdAt).toLocaleDateString(undefined, { dateStyle: 'medium' }),
                })}
              </Text>
            </div>
            <Tooltip label={t('account.addFirst')} disabled={m.canRemove}>
              <Button
                size="xs"
                variant="subtle"
                color="red"
                disabled={!m.canRemove}
                loading={busy === m.id}
                onClick={() => setRemoving(m)}
              >
                {t('account.remove')}
              </Button>
            </Tooltip>
          </Group>
        ))}
        {(providers.length > 0 || canAddPassword) && (
          <Group gap="xs">
            {providers.map((p) => (
              <Button key={p.id} size="xs" variant="default" loading={busy === p.id} onClick={() => link(p.id)}>
                {t('account.link', { provider: p.name })}
              </Button>
            ))}
            {canAddPassword && !addingPassword && (
              <Button size="xs" variant="default" onClick={() => setAddingPassword(true)}>
                {t('account.addPassword')}
              </Button>
            )}
          </Group>
        )}
        {addingPassword && (
          <AddPasswordForm
            minLength={minPasswordLength}
            onCancel={() => setAddingPassword(false)}
            onDone={() => {
              setAddingPassword(false);
              notifications.show({ message: t('account.passwordAdded') });
              refresh();
            }}
          />
        )}
      </Stack>
      <Modal
        opened={!!removing}
        onClose={() => setRemoving(null)}
        title={t('account.removeTitle', { method: removing?.label ?? '' })}
      >
        <Stack gap="sm">
          <Text size="sm">{t('account.removeBody')}</Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setRemoving(null)}>
              {t('account.keep')}
            </Button>
            <Button color="red" loading={!!busy} onClick={() => removing && remove(removing)}>
              {t('account.remove')}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Paper>
  );
}

function AddPasswordForm({
  minLength,
  onCancel,
  onDone,
}: {
  minLength: number;
  onCancel: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation(['auth', 'common']);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (password.length < minLength) return setError(t('account.minLength', { count: minLength }));
    if (password !== again) return setError(t('account.noMatch'));
    setBusy(true);
    setError(null);
    try {
      await api('/api/me/sign-in-methods/password', { method: 'POST', body: { username, password } });
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('common:unreachable'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit}>
      <Stack gap="sm" maw={360}>
        <TextInput
          label={t('account.username')}
          description={t('account.usernameHint')}
          value={username}
          onChange={(e) => setUsername(e.currentTarget.value)}
          autoComplete="username"
          required
        />
        <PasswordInput
          label={t('account.password')}
          description={t('account.atLeast', { count: minLength })}
          value={password}
          onChange={(e) => setPassword(e.currentTarget.value)}
          autoComplete="new-password"
          required
        />
        <PasswordInput
          label={t('account.passwordAgain')}
          value={again}
          onChange={(e) => setAgain(e.currentTarget.value)}
          autoComplete="new-password"
          required
        />
        {error && (
          <Alert color="red" variant="light">
            {error}
          </Alert>
        )}
        <Group gap="xs">
          <Button type="submit" loading={busy} disabled={!username || !password || !again}>
            {t('account.addPasswordButton')}
          </Button>
          <Button variant="subtle" color="gray" onClick={onCancel}>
            {t('common:cancel')}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}
