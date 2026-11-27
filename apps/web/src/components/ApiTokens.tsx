// Settings → API tokens (decided 2026-11-27): create, list and revoke the tokens that let
// Claude (through /mcp) or a script read this collection. A new token defaults to read only
// and a one-year expiry. The full token is shown once, with a Copy button and the command
// to connect Claude Code; RailTally only keeps a hash of it.

import {
  Alert,
  Badge,
  Button,
  Code,
  CopyButton,
  Group,
  Modal,
  Paper,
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
import { ApiError, api } from '../lib/api.ts';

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

const LEVELS: { value: Level; label: string; help: string }[] = [
  { value: 'read', label: 'Read only', help: 'Look things up: search, "do I own this?", stats, reports.' },
  {
    value: 'write:draft',
    label: 'Drafts only',
    help: 'Claude can also make drafts (orders from receipts, items) that you approve.',
  },
  {
    value: 'write',
    label: 'Full write',
    help: 'Scripts can add and change items directly. Claude (MCP) still only makes drafts.',
  },
];
const levelOf = (scopes: Level[]): Level =>
  scopes.includes('write') ? 'write' : scopes.includes('write:draft') ? 'write:draft' : 'read';
const date = (ms: number | null) => (ms ? new Date(ms).toLocaleDateString(undefined, { dateStyle: 'medium' }) : null);

export function ApiTokens({ collectionId, role }: { collectionId: string; role: string }) {
  const queryClient = useQueryClient();
  const key = ['api-tokens'];
  const tokens = useQuery({
    queryKey: key,
    queryFn: async () => (await api<{ tokens: Token[] }>('/api/tokens')).tokens,
  });
  const [creating, setCreating] = useState(false);
  const [shown, setShown] = useState<{ token: string; name: string } | null>(null);
  const [confirming, setConfirming] = useState<Token | null>(null);
  const mine = (tokens.data ?? []).filter((t) => t.collectionId === collectionId);
  const active = mine.filter((t) => !t.revokedAt && (!t.expiresAt || t.expiresAt > Date.now()));
  const old = mine.filter((t) => !active.includes(t));

  const revoke = async (t: Token) => {
    try {
      await api(`/api/tokens/${t.id}`, { method: 'DELETE' });
      await queryClient.invalidateQueries({ queryKey: key });
      notifications.show({ message: `"${t.name}" revoked. Anything using it stops working now.` });
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : 'Could not revoke it.' });
    }
  };

  return (
    <Paper withBorder p="md" radius="md">
      <Stack gap="sm">
        <Group justify="space-between" align="flex-start">
          <div>
            <Title order={4}>API tokens</Title>
            <Text size="sm" c="dimmed">
              Let Claude (or a script) read this collection. Each token works for this collection only, and never for
              more than your own role allows. Tokens are yours: other members don't see them.
            </Text>
          </div>
          <Button leftSection={<IconPlus size={16} />} onClick={() => setCreating(true)} style={{ flexShrink: 0 }}>
            New token
          </Button>
        </Group>
        {active.length === 0 ? (
          <Text size="sm" c="dimmed">
            No tokens yet.
          </Text>
        ) : (
          <Table>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Name</Table.Th>
                <Table.Th>Can</Table.Th>
                <Table.Th>Last used</Table.Th>
                <Table.Th>Expires</Table.Th>
                <Table.Th />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {active.map((t) => (
                <Table.Tr key={t.id}>
                  <Table.Td>
                    <Text size="sm">{t.name}</Text>
                    <Text size="xs" c="dimmed" ff="monospace">
                      {t.prefix}…
                    </Text>
                  </Table.Td>
                  <Table.Td>
                    <Badge variant="light" color={levelOf(t.scopes) === 'read' ? 'rtgreen' : 'brass'}>
                      {LEVELS.find((l) => l.value === levelOf(t.scopes))?.label}
                    </Badge>
                  </Table.Td>
                  <Table.Td>
                    <Text size="sm">{date(t.lastUsedAt) ?? 'Never'}</Text>
                  </Table.Td>
                  <Table.Td>
                    <Text size="sm">{date(t.expiresAt) ?? 'Never'}</Text>
                  </Table.Td>
                  <Table.Td ta="right">
                    <Button size="xs" variant="subtle" color="red" onClick={() => setConfirming(t)}>
                      Revoke
                    </Button>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        )}
        {old.length > 0 && (
          <Text size="xs" c="dimmed">
            {old.length} revoked or expired token{old.length === 1 ? '' : 's'} not shown.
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
      <Modal opened={!!confirming} onClose={() => setConfirming(null)} title="Revoke this token?">
        <Stack>
          <Text size="sm">
            Anything using "{confirming?.name}" (for example Claude) stops working right away. This can't be undone; you
            can make a new token.
          </Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setConfirming(null)}>
              Cancel
            </Button>
            <Button
              color="red"
              onClick={async () => {
                const t = confirming;
                setConfirming(null);
                if (t) await revoke(t);
              }}
            >
              Revoke
            </Button>
          </Group>
        </Stack>
      </Modal>
      <Modal opened={!!shown} onClose={() => setShown(null)} title={`Token "${shown?.name ?? ''}" created`} size="lg">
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
  const [name, setName] = useState('Claude');
  const [level, setLevel] = useState<Level>('read');
  const [expires, setExpires] = useState('365');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Viewers can only read; editors and owners can pick any level.
  const levels = role === 'viewer' ? LEVELS.filter((l) => l.value === 'read') : LEVELS;

  const create = async () => {
    if (!name.trim()) {
      setError('Give it a name, e.g. "Claude on my laptop"');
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
      setError(err instanceof ApiError ? err.message : 'Could not create it.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal opened={opened} onClose={onClose} title="New API token">
      <Stack>
        <TextInput
          label="Name"
          description="So you can tell tokens apart"
          value={name}
          onChange={(e) => setName(e.currentTarget.value)}
        />
        <Select
          label="What it can do"
          data={levels.map((l) => ({ value: l.value, label: l.label }))}
          value={level}
          onChange={(v) => setLevel((v ?? 'read') as Level)}
          allowDeselect={false}
          description={LEVELS.find((l) => l.value === level)?.help}
        />
        <Select
          label="Expires"
          data={[
            { value: '30', label: 'In 30 days' },
            { value: '90', label: 'In 90 days' },
            { value: '365', label: 'In 1 year' },
            { value: 'never', label: 'Never' },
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
            Cancel
          </Button>
          <Button loading={busy} onClick={create}>
            Create token
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

function ShowToken({ token, onDone }: { token: string; onDone: () => void }) {
  const mcpUrl = `${window.location.origin}/mcp`;
  const command = `claude mcp add --transport http railtally ${mcpUrl} --header "Authorization: Bearer ${token}"`;
  return (
    <Stack>
      <Alert color="brass" icon={<IconAlertTriangle size={18} />}>
        Copy it now: this is the only time RailTally shows the whole token. If you lose it, revoke it and make a new
        one.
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
              {copied ? 'Copied' : 'Copy'}
            </Button>
          )}
        </CopyButton>
      </Group>
      <div>
        <Text size="sm" fw={500}>
          Connect Claude Code
        </Text>
        <Text size="xs" c="dimmed" mb={4}>
          Run this in a terminal on the computer you use Claude on. For Claude Desktop, see the README's MCP section.
        </Text>
        <Group gap="xs" wrap="nowrap">
          <Code block style={{ flex: 1, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
            {command}
          </Code>
          <CopyButton value={command}>
            {({ copied, copy }) => (
              <Button
                size="xs"
                variant="light"
                onClick={copy}
                leftSection={copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
              >
                {copied ? 'Copied' : 'Copy'}
              </Button>
            )}
          </CopyButton>
        </Group>
      </div>
      <Group justify="flex-end">
        <Button onClick={onDone}>Done</Button>
      </Group>
    </Stack>
  );
}
