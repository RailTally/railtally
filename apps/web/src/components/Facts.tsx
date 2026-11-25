// Read-view building blocks shared by the item and order pages: a titled card and a
// label/value row that hides itself when there's nothing to show.

import { Group, Paper, Stack, Text, Title } from '@mantine/core';
import type { ReactNode } from 'react';

export function Card({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <Paper withBorder p="md" radius="md">
      <Group justify="space-between" mb="xs" wrap="nowrap">
        <Title order={5}>{title}</Title>
        {action}
      </Group>
      <Stack gap={4}>{children}</Stack>
    </Paper>
  );
}

export function Fact({ label, value }: { label: string; value: ReactNode | null | undefined }) {
  if (value == null || value === '') return null;
  return (
    <Group gap="xs" wrap="nowrap" align="flex-start">
      <Text size="sm" c="dimmed" w={130} style={{ flexShrink: 0 }}>
        {label}
      </Text>
      <Text size="sm">{value}</Text>
    </Group>
  );
}
