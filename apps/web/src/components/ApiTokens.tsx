// Settings → API tokens (decided 2026-11-27): create, list and revoke the tokens that let
// Claude (through /mcp) or a script read this collection. A new token defaults to read only
// and a one-year expiry. The full token is shown once, with a Copy button and the command
// to connect Claude Code; RailTally only keeps a hash of it.

import {
  Alert,
  Anchor,
  Badge,
  Button,
  Code,
  CopyButton,
  Group,
  Modal,
  Paper,
  SegmentedControl,
  Select,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconAlertTriangle, IconCheck, IconCopy, IconPlus } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { ApiError, api } from '../lib/api.ts';

/** Where the guide explains connecting Claude and other assistants. */
const ASSISTANTS_GUIDE = 'https://railtally.com/guide/assistants/#connecting-an-assistant';

type Level = 'read' | 'write:draft' | 'write';
interface Token {
  id: string;
  name: string;
  prefix: string;
  collectionId: string;
  collectionName: string;
  scopes: Level[];
  createdAt: number;
  lastUsedAt: number | null;
  expiresAt: number | null;
  revokedAt: number | null;
}

const LEVELS = [
  { value: 'read', label: 'tokens.read', help: 'tokens.readHelp' },
  { value: 'write:draft', label: 'tokens.draft', help: 'tokens.draftHelp' },
  { value: 'write', label: 'tokens.write', help: 'tokens.writeHelp' },
] as const satisfies readonly { value: Level; label: string; help: string }[];
const levelOf = (scopes: Level[]): Level =>
  scopes.includes('write') ? 'write' : scopes.includes('write:draft') ? 'write:draft' : 'read';
const date = (ms: number | null) => (ms ? new Date(ms).toLocaleDateString(undefined, { dateStyle: 'medium' }) : null);

export function ApiTokens({ collectionId, role }: { collectionId: string; role: string }) {
  const { t } = useTranslation(['settings', 'common']);
  const queryClient = useQueryClient();
  const key = ['api-tokens'];
  const tokens = useQuery({
    queryKey: key,
    queryFn: async () => (await api<{ tokens: Token[] }>('/api/tokens')).tokens,
  });
  const [creating, setCreating] = useState(false);
  const [shown, setShown] = useState<{ token: string; name: string } | null>(null);
  const [confirming, setConfirming] = useState<Token | null>(null);
  const mine = (tokens.data ?? []).filter((tok) => tok.collectionId === collectionId);
  const active = mine.filter((tok) => !tok.revokedAt && (!tok.expiresAt || tok.expiresAt > Date.now()));
  const old = mine.filter((tok) => !active.includes(tok));

  const revoke = async (tok: Token) => {
    try {
      await api(`/api/tokens/${tok.id}`, { method: 'DELETE' });
      await queryClient.invalidateQueries({ queryKey: key });
      notifications.show({ message: t('tokens.revoked', { name: tok.name }) });
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('tokens.revokeFailed') });
    }
  };

  return (
    <Paper withBorder p="md" radius="md">
      <Stack gap="sm">
        <Group justify="space-between" align="flex-start">
          <div>
            <Title order={4}>{t('tokens.title')}</Title>
            <Text size="sm" c="dimmed">
              {t('tokens.intro')}
            </Text>
          </div>
          <Button leftSection={<IconPlus size={16} />} onClick={() => setCreating(true)} style={{ flexShrink: 0 }}>
            {t('tokens.new')}
          </Button>
        </Group>
        {active.length === 0 ? (
          <Text size="sm" c="dimmed">
            {t('tokens.none')}
          </Text>
        ) : (
          <Table>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{t('tokens.name')}</Table.Th>
                <Table.Th>{t('tokens.can')}</Table.Th>
                <Table.Th>{t('tokens.lastUsed')}</Table.Th>
                <Table.Th>{t('tokens.expires')}</Table.Th>
                <Table.Th />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {active.map((tok) => (
                <Table.Tr key={tok.id}>
                  <Table.Td>
                    <Text size="sm">{tok.name}</Text>
                    <Text size="xs" c="dimmed" ff="monospace">
                      {tok.prefix}…
                    </Text>
                  </Table.Td>
                  <Table.Td>
                    <Badge variant="light" color={levelOf(tok.scopes) === 'read' ? 'rtgreen' : 'brass'}>
                      {t(LEVELS.find((l) => l.value === levelOf(tok.scopes))?.label ?? 'tokens.read')}
                    </Badge>
                  </Table.Td>
                  <Table.Td>
                    <Text size="sm">{date(tok.lastUsedAt) ?? t('tokens.never')}</Text>
                  </Table.Td>
                  <Table.Td>
                    <Text size="sm">{date(tok.expiresAt) ?? t('tokens.never')}</Text>
                  </Table.Td>
                  <Table.Td ta="right">
                    <Button size="xs" variant="subtle" color="red" onClick={() => setConfirming(tok)}>
                      {t('tokens.revoke')}
                    </Button>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        )}
        {old.length > 0 && (
          <Text size="xs" c="dimmed">
            {t('tokens.hidden', { count: old.length })}
          </Text>
        )}
      </Stack>

      <NewToken
        opened={creating}
        collectionId={collectionId}
        role={role}
        onClose={() => setCreating(false)}
        onCreated={async (token, name) => {
          setCreating(false);
          setShown({ token, name });
          await queryClient.invalidateQueries({ queryKey: key });
        }}
      />
      <Modal opened={!!confirming} onClose={() => setConfirming(null)} title={t('tokens.revokeTitle')}>
        <Stack>
          <Text size="sm">{t('tokens.revokeBody', { name: confirming?.name ?? '' })}</Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setConfirming(null)}>
              {t('common:cancel')}
            </Button>
            <Button
              color="red"
              onClick={async () => {
                const tok = confirming;
                setConfirming(null);
                if (tok) await revoke(tok);
              }}
            >
              {t('tokens.revoke')}
            </Button>
          </Group>
        </Stack>
      </Modal>
      <Modal
        opened={!!shown}
        onClose={() => setShown(null)}
        title={t('tokens.created', { name: shown?.name ?? '' })}
        size="lg"
      >
        {shown && <ShowToken token={shown.token} onDone={() => setShown(null)} />}
      </Modal>
    </Paper>
  );
}

function NewToken({
  opened,
  collectionId,
  role,
  onClose,
  onCreated,
}: {
  opened: boolean;
  collectionId: string;
  role: string;
  onClose: () => void;
  onCreated: (token: string, name: string) => void;
}) {
  const { t } = useTranslation(['settings', 'common']);
  const [name, setName] = useState('Claude');
  const [level, setLevel] = useState<Level>('read');
  const [expires, setExpires] = useState('365');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Viewers can only read; editors and owners can pick any level.
  const levels = role === 'viewer' ? LEVELS.filter((l) => l.value === 'read') : LEVELS;

  const create = async () => {
    if (!name.trim()) {
      setError(t('tokens.needName'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ token: string; name: string }>('/api/tokens', {
        method: 'POST',
        body: {
          name: name.trim(),
          scope: level,
          collectionId,
          expiresInDays: expires === 'never' ? null : Number(expires),
        },
      });
      onCreated(res.token, res.name);
      setName('Claude');
      setLevel('read');
      setExpires('365');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('tokens.createFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal opened={opened} onClose={onClose} title={t('tokens.newTitle')}>
      <Stack>
        <TextInput
          label={t('tokens.name')}
          description={t('tokens.nameHint')}
          value={name}
          onChange={(e) => setName(e.currentTarget.value)}
        />
        <Select
          label={t('tokens.whatItCanDo')}
          data={levels.map((l) => ({ value: l.value, label: t(l.label) }))}
          value={level}
          onChange={(v) => setLevel((v ?? 'read') as Level)}
          allowDeselect={false}
          description={t(LEVELS.find((l) => l.value === level)?.help ?? 'tokens.readHelp')}
        />
        <Select
          label={t('tokens.expires')}
          data={[
            { value: '30', label: t('tokens.in30') },
            { value: '90', label: t('tokens.in90') },
            { value: '365', label: t('tokens.in365') },
            { value: 'never', label: t('tokens.never') },
          ]}
          value={expires}
          onChange={(v) => setExpires(v ?? '365')}
          allowDeselect={false}
        />
        {error && (
          <Text c="red" size="sm">
            {error}
          </Text>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            {t('common:cancel')}
          </Button>
          <Button loading={busy} onClick={create}>
            {t('tokens.create')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

function ShowToken({ token, onDone }: { token: string; onDone: () => void }) {
  const { t } = useTranslation('settings');
  const mcpUrl = `${window.location.origin}/mcp`;
  const [client, setClient] = useState<'code' | 'desktop'>('code');
  const command = `claude mcp add --transport http railtally ${mcpUrl} --header "Authorization: Bearer ${token}"`;
  // Claude Desktop on another computer reaches /mcp through the mcp-remote bridge. The token
  // goes in env, not args: Windows splits arguments at the space in "Bearer rt_...".
  // mcp-remote refuses plain http:// except for localhost unless told --allow-http.
  const plainHttp =
    window.location.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
  const desktopConfig = JSON.stringify(
    {
      mcpServers: {
        railtally: {
          command: 'npx',
          args: [
            'mcp-remote',
            mcpUrl,
            '--header',
            // biome-ignore lint/suspicious/noTemplateCurlyInString: mcp-remote fills in ${AUTH_HEADER} from env itself
            'Authorization:${AUTH_HEADER}',
            ...(plainHttp ? ['--allow-http'] : []),
          ],
          env: { AUTH_HEADER: `Bearer ${token}` },
        },
      },
    },
    null,
    2,
  );
  const snippet = client === 'code' ? command : desktopConfig;
  return (
    <Stack>
      <Alert color="brass" icon={<IconAlertTriangle size={18} />}>
        {t('tokens.copyNow')}
      </Alert>
      <Group gap="xs" wrap="nowrap">
        <Code block style={{ flex: 1, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
          {token}
        </Code>
        <CopyButton value={token}>
          {({ copied, copy }) => (
            <Button
              size="xs"
              variant="light"
              onClick={copy}
              leftSection={copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
            >
              {copied ? t('tokens.copied') : t('tokens.copy')}
            </Button>
          )}
        </CopyButton>
      </Group>
      <div>
        <Group justify="space-between" mb={4}>
          <Text size="sm" fw={500}>
            {t('tokens.connect')}
          </Text>
          <SegmentedControl
            aria-label={t('tokens.connect')}
            size="xs"
            value={client}
            onChange={(v) => setClient(v as 'code' | 'desktop')}
            data={[
              { value: 'code', label: t('tokens.claudeCode') },
              { value: 'desktop', label: t('tokens.claudeDesktop') },
            ]}
          />
        </Group>
        <Text size="xs" c="dimmed" mb={4}>
          <Trans
            t={t}
            i18nKey={client === 'code' ? 'tokens.connectHint' : 'tokens.desktopHint'}
            components={{ guide: <Anchor href={ASSISTANTS_GUIDE} target="_blank" rel="noopener noreferrer" /> }}
          />
        </Text>
        <Group gap="xs" wrap="nowrap" align="flex-start">
          <Code block style={{ flex: 1, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
            {snippet}
          </Code>
          <CopyButton value={snippet}>
            {({ copied, copy }) => (
              <Button
                size="xs"
                variant="light"
                onClick={copy}
                leftSection={copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
              >
                {copied ? t('tokens.copied') : t('tokens.copy')}
              </Button>
            )}
          </CopyButton>
        </Group>
      </div>
      <Group justify="flex-end">
        <Button onClick={onDone}>{t('tokens.done')}</Button>
      </Group>
    </Stack>
  );
}
