// Settings → Admin → Accounts (decided 2026-11-28). Administrators see every account on this
// RailTally, create password accounts without an invite link (with a temporary password the
// person must change at their first sign-in, optionally straight into a collection they own),
// set a temporary password for someone who forgot theirs, and make or remove administrators
// (there is always at least one). Browser login only; never API tokens or Claude.

import {
  ActionIcon,
  Badge,
  Button,
  CopyButton,
  Group,
  Paper,
  Select,
  Stack,
  Switch,
  Table,
  Text,
  TextInput,
  Title,
  Tooltip,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconCheck, IconCopy, IconKey, IconRefresh } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import i18n from '../i18n/index.ts';
import { ApiError, api } from '../lib/api.ts';
import { useAuthStatus, useCollections } from '../lib/auth.ts';
import { ROLE_LABELS } from '../lib/labels.ts';

interface AccountRow {
  id: string;
  displayName: string;
  email: string | null;
  isInstanceAdmin: boolean;
  mustChangePassword: boolean;
  username: string | null;
  signIn: string[];
  collections: number;
  lastLoginAt: number | null;
  disabledAt: number | null;
}

interface AccountsData {
  accounts: AccountRow[];
  canCreate: boolean;
  minPasswordLength: number;
}

const SIGN_IN = ['local', 'oidc', 'trusted_header'] as const;
const signInLabel = (s: string) =>
  (SIGN_IN as readonly string[]).includes(s) ? i18n.t(`settings:accounts.signIn.${s as (typeof SIGN_IN)[number]}`) : s;

/** A temporary password that is easy to read out or type: 3 groups of 4, no look-alike characters. */
function tempPassword(): string {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  const s = Array.from(bytes, (b) => chars[b % chars.length]).join('');
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`;
}

function CopyPassword({ value }: { value: string }) {
  const { t } = useTranslation('settings');
  return (
    <CopyButton value={value}>
      {({ copied, copy }) => (
        <Tooltip label={copied ? t('accounts.copied') : t('accounts.copy')}>
          <ActionIcon variant="subtle" color="gray" onClick={copy} aria-label={t('accounts.copyPassword')}>
            {copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
          </ActionIcon>
        </Tooltip>
      )}
    </CopyButton>
  );
}

export function AccountsAdmin({ collectionId }: { collectionId: string }) {
  const { t } = useTranslation(['settings', 'common']);
  const ROLES = (['owner', 'editor', 'viewer'] as const).map((value) => ({ value, label: ROLE_LABELS[value] }));
  const queryClient = useQueryClient();
  const me = useAuthStatus().data?.user;
  const collections = useCollections(true);
  const key = ['admin-accounts'];
  const accounts = useQuery({ queryKey: key, queryFn: () => api<AccountsData>('/api/admin/accounts') });
  const owned = (collections.data ?? []).filter((c) => c.role === 'owner');

  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState(tempPassword);
  const [joinId, setJoinId] = useState<string | null>(collectionId);
  const [role, setRole] = useState<string>('editor');
  const [made, setMade] = useState<{ username: string; password: string } | null>(null);
  const [resetFor, setResetFor] = useState<{ id: string; name: string; password: string } | null>(null);
  const [resetDone, setResetDone] = useState<{ name: string; password: string } | null>(null);

  const call = async (fn: () => Promise<unknown>, done?: string) => {
    try {
      await fn();
      await queryClient.invalidateQueries({ queryKey: key });
      if (done) notifications.show({ message: done });
      return true;
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('accounts.failed') });
      return false;
    }
  };

  if (!accounts.data) return null;
  const { canCreate, minPasswordLength } = accounts.data;
  const list = accounts.data.accounts;

  const create = async () => {
    const name = username.trim().toLowerCase();
    const ok = await call(() =>
      api('/api/admin/accounts', {
        method: 'POST',
        body: {
          username,
          password,
          ...(displayName.trim() ? { displayName: displayName.trim() } : {}),
          ...(joinId ? { collectionId: joinId, role } : {}),
        },
      }),
    );
    if (ok) {
      setMade({ username: name, password });
      setUsername('');
      setDisplayName('');
      setPassword(tempPassword());
      await queryClient.invalidateQueries({ queryKey: ['people'] });
    }
  };

  return (
    <Stack gap="md">
      <Paper withBorder p="md" radius="md">
        <Stack gap="sm">
          <div>
            <Title order={4}>{t('accounts.title')}</Title>
            <Text size="sm" c="dimmed">
              {t('accounts.intro')}
            </Text>
          </div>
          <Table.ScrollContainer minWidth={560}>
            <Table verticalSpacing="xs">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>{t('accounts.name')}</Table.Th>
                  <Table.Th>{t('accounts.signsInWith')}</Table.Th>
                  <Table.Th>{t('accounts.collections')}</Table.Th>
                  <Table.Th>{t('accounts.lastSignedIn')}</Table.Th>
                  <Table.Th>{t('accounts.administrator')}</Table.Th>
                  <Table.Th />
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {list.map((a) => (
                  <Table.Tr key={a.id}>
                    <Table.Td>
                      <Text size="sm">
                        {a.displayName}
                        {a.id === me?.id && (
                          <Badge size="xs" variant="light" ml={6}>
                            {t('accounts.you')}
                          </Badge>
                        )}
                        {a.disabledAt !== null && (
                          <Badge size="xs" color="gray" variant="light" ml={6}>
                            {t('accounts.turnedOff')}
                          </Badge>
                        )}
                      </Text>
                      {a.mustChangePassword && (
                        <Text size="xs" c="dimmed">
                          {t('accounts.hasTemporary')}
                        </Text>
                      )}
                    </Table.Td>
                    <Table.Td>
                      <Text size="sm">
                        {a.signIn.map(signInLabel).join(', ')}
                        {a.username && (
                          <Text span size="xs" c="dimmed">
                            {' '}
                            ({a.username})
                          </Text>
                        )}
                      </Text>
                    </Table.Td>
                    <Table.Td>
                      <Text size="sm">{a.collections}</Text>
                    </Table.Td>
                    <Table.Td>
                      <Text size="sm" c="dimmed">
                        {a.lastLoginAt ? new Date(a.lastLoginAt).toLocaleDateString() : t('accounts.never')}
                      </Text>
                    </Table.Td>
                    <Table.Td>
                      <Switch
                        checked={a.isInstanceAdmin}
                        aria-label={t('accounts.isAdmin', { name: a.displayName })}
                        disabled={a.disabledAt !== null}
                        onChange={(e) => {
                          const on = e.currentTarget.checked;
                          void call(
                            () =>
                              api(`/api/admin/accounts/${a.id}`, { method: 'PATCH', body: { isInstanceAdmin: on } }),
                            on
                              ? t('accounts.nowAdmin', { name: a.displayName })
                              : t('accounts.noLongerAdmin', { name: a.displayName }),
                          ).then((ok) => {
                            if (ok && a.id === me?.id && !on) window.location.assign('/');
                          });
                        }}
                      />
                    </Table.Td>
                    <Table.Td ta="right">
                      {a.username && a.id !== me?.id && (
                        <Tooltip label={t('accounts.setTemporary')}>
                          <ActionIcon
                            variant="subtle"
                            color="gray"
                            aria-label={t('accounts.setTemporaryFor', { name: a.displayName })}
                            onClick={() => {
                              setResetDone(null);
                              setResetFor({ id: a.id, name: a.displayName, password: tempPassword() });
                            }}
                          >
                            <IconKey size={14} />
                          </ActionIcon>
                        </Tooltip>
                      )}
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>

          {resetFor && (
            <Paper withBorder p="sm" bg="var(--mantine-color-default-hover)">
              <Stack gap="xs">
                <Text size="sm" fw={500}>
                  {t('accounts.temporaryFor', { name: resetFor.name })}
                </Text>
                <Text size="xs" c="dimmed">
                  {t('accounts.temporaryHint')}
                </Text>
                <Group align="flex-end" gap="xs">
                  <TextInput
                    value={resetFor.password}
                    onChange={(e) => setResetFor({ ...resetFor, password: e.currentTarget.value })}
                    w={220}
                    aria-label={t('accounts.temporary')}
                  />
                  <CopyPassword value={resetFor.password} />
                  <Button
                    disabled={resetFor.password.length < minPasswordLength}
                    onClick={async () => {
                      const ok = await call(() =>
                        api(`/api/admin/accounts/${resetFor.id}/password`, {
                          method: 'POST',
                          body: { password: resetFor.password },
                        }),
                      );
                      if (ok) {
                        setResetDone({ name: resetFor.name, password: resetFor.password });
                        setResetFor(null);
                      }
                    }}
                  >
                    {t('accounts.setIt')}
                  </Button>
                  <Button variant="subtle" color="gray" onClick={() => setResetFor(null)}>
                    {t('common:cancel')}
                  </Button>
                </Group>
              </Stack>
            </Paper>
          )}
          {resetDone && (
            <Text size="sm">
              <Trans
                t={t}
                i18nKey="accounts.resetDone"
                values={{ name: resetDone.name, password: resetDone.password }}
                components={{ b: <b />, copy: <CopyPassword value={resetDone.password} /> }}
              />
            </Text>
          )}
        </Stack>
      </Paper>

      <Paper withBorder p="md" radius="md">
        <Stack gap="sm">
          <div>
            <Title order={4}>{t('accounts.createTitle')}</Title>
            <Text size="sm" c="dimmed">
              {t('accounts.createHint')}
            </Text>
          </div>
          {canCreate ? (
            <>
              <Group align="flex-end" wrap="wrap">
                <TextInput
                  label={t('accounts.username')}
                  placeholder={t('accounts.usernamePlaceholder')}
                  value={username}
                  onChange={(e) => setUsername(e.currentTarget.value)}
                  w={180}
                  autoComplete="off"
                />
                <TextInput
                  label={t('accounts.displayName')}
                  placeholder={t('accounts.displayNamePlaceholder')}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.currentTarget.value)}
                  w={200}
                />
                <TextInput
                  label={t('accounts.temporary')}
                  value={password}
                  onChange={(e) => setPassword(e.currentTarget.value)}
                  w={200}
                  autoComplete="off"
                  rightSection={
                    <ActionIcon
                      variant="subtle"
                      color="gray"
                      aria-label={t('accounts.newTemporary')}
                      onClick={() => setPassword(tempPassword())}
                    >
                      <IconRefresh size={14} />
                    </ActionIcon>
                  }
                />
              </Group>
              <Group align="flex-end" wrap="wrap">
                <Select
                  label={t('accounts.addTo')}
                  placeholder={t('accounts.noCollection')}
                  data={owned.map((c) => ({ value: c.id, label: c.name }))}
                  value={joinId}
                  onChange={setJoinId}
                  clearable
                  w={220}
                />
                {joinId && (
                  <Select
                    label={t('accounts.as')}
                    data={ROLES}
                    value={role}
                    allowDeselect={false}
                    onChange={(v) => setRole(v ?? 'editor')}
                    w={140}
                  />
                )}
                <Button disabled={!username.trim() || password.length < minPasswordLength} onClick={create}>
                  {t('accounts.create')}
                </Button>
              </Group>
              <Text size="xs" c="dimmed">
                {t('accounts.ownOnly')}
              </Text>
              {made && (
                <Paper withBorder p="sm" bg="var(--mantine-color-default-hover)">
                  <Group gap={4}>
                    <Text size="sm">
                      <Trans
                        t={t}
                        i18nKey="accounts.created"
                        values={{ username: made.username, password: made.password }}
                        components={{ b: <b /> }}
                      />
                    </Text>
                    <CopyPassword value={made.password} />
                  </Group>
                  <Text size="xs" c="dimmed">
                    {t('accounts.giveThem')}
                  </Text>
                </Paper>
              )}
            </>
          ) : (
            <Text size="sm" c="dimmed">
              {t('accounts.noPasswords')}
            </Text>
          )}
        </Stack>
      </Paper>
    </Stack>
  );
}
