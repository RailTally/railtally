// Sale sheet (roadmap 6.9 FS2, design approved 2026-12-14): the For sale tab's items, with
// the tab's filters, as a printable PDF (photo, condition, sale note, asking price) or as
// plain text to paste into a club post or forum. The title and contact line are remembered
// in this browser only; the server never stores them.

import { Button, CopyButton, Group, Modal, SegmentedControl, Stack, Text, Textarea, TextInput } from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { IconCheck, IconCopy, IconDownload } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { inCollection } from '../lib/api.ts';

const KEY = 'railtally.saleSheet';

function remembered(): { title: string; contact: string; paper: 'letter' | 'a4' } {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return {
      title: typeof saved.title === 'string' ? saved.title : '',
      contact: typeof saved.contact === 'string' ? saved.contact : '',
      paper: saved.paper === 'a4' ? 'a4' : 'letter',
    };
  } catch {
    return { title: '', contact: '', paper: 'letter' };
  }
}

export function SaleSheetModal({
  opened,
  collectionId,
  collectionName,
  filters,
  onClose,
}: {
  opened: boolean;
  collectionId: string;
  /** Shown in the heading's placeholder: the sheet's heading when left blank. */
  collectionName: string;
  /** The For sale tab's filters, as export query parameters (category, locationId, tagId, ...). */
  filters: Record<string, string>;
  onClose: () => void;
}) {
  const { t } = useTranslation(['items', 'common']);
  const [form, setForm] = useState(remembered);
  const update = (patch: Partial<typeof form>) =>
    setForm((f) => {
      const next = { ...f, ...patch };
      localStorage.setItem(KEY, JSON.stringify(next));
      return next;
    });
  const [shown] = useDebouncedValue(form, 400);
  const query = (f: typeof form) =>
    new URLSearchParams(
      Object.entries({ ...filters, title: f.title.trim(), contact: f.contact.trim(), paper: f.paper }).filter(
        ([, v]) => v,
      ),
    ).toString();
  // Under the collection's key, so any change to the collection refreshes it, and always fetched
  // afresh when the dialog opens: copied text must never advertise a sold item or an old price
  // (Codex adversarial review of FS2).
  const text = useQuery({
    queryKey: [collectionId, 'sale-sheet', 'text', query(shown)],
    enabled: opened,
    staleTime: 0,
    queryFn: async () => {
      const res = await fetch(inCollection(collectionId, `/export/sale-sheet.txt?${query(shown)}`), {
        credentials: 'same-origin',
      });
      if (!res.ok) throw new Error(String(res.status));
      return res.text();
    },
  });

  // Copy only the text made from what the form says now: not while a change is still waiting to
  // be sent (a cleared contact line would otherwise be copied the old way), being fetched, or
  // waiting for the network (offline, the last answer may list a sold item).
  const current = query(shown) === query(form) && text.isSuccess && text.fetchStatus === 'idle';

  return (
    <Modal opened={opened} onClose={onClose} title={t('saleSheet.title')} size="lg">
      <Stack gap="sm">
        <Text size="sm" c="dimmed">
          {t('saleSheet.intro')}
        </Text>
        <TextInput
          label={t('saleSheet.heading')}
          placeholder={t('saleSheet.headingPlaceholder', { collection: collectionName })}
          maxLength={120}
          value={form.title}
          onChange={(e) => update({ title: e.currentTarget.value })}
        />
        <TextInput
          label={t('saleSheet.contact')}
          description={t('saleSheet.contactHint')}
          maxLength={200}
          value={form.contact}
          onChange={(e) => update({ contact: e.currentTarget.value })}
        />
        <div>
          <Text size="sm" fw={500} mb={4}>
            {t('saleSheet.paper')}
          </Text>
          <SegmentedControl
            aria-label={t('saleSheet.paper')}
            value={form.paper}
            onChange={(v) => update({ paper: v === 'a4' ? 'a4' : 'letter' })}
            data={[
              { value: 'letter', label: t('saleSheet.letter') },
              { value: 'a4', label: t('saleSheet.a4') },
            ]}
          />
        </div>
        <Textarea
          label={t('saleSheet.textLabel')}
          description={t('saleSheet.textHint')}
          readOnly
          autosize
          minRows={4}
          maxRows={12}
          value={text.data ?? (text.isError ? t('saleSheet.textError') : '')}
          styles={{ input: { fontFamily: 'monospace', fontSize: 12 } }}
        />
        <Group justify="flex-end">
          <Button variant="subtle" color="gray" onClick={onClose}>
            {t('common:close')}
          </Button>
          {/* Browsers allow copying only on a secure address (https or this computer). */}
          {window.isSecureContext && navigator.clipboard && (
            <CopyButton value={text.data ?? ''}>
              {({ copied, copy }) => (
                <Button
                  variant="default"
                  onClick={copy}
                  disabled={!current || !text.data}
                  leftSection={copied ? <IconCheck size={16} /> : <IconCopy size={16} />}
                >
                  {copied ? t('saleSheet.copied') : t('saleSheet.copy')}
                </Button>
              )}
            </CopyButton>
          )}
          <Button
            component="a"
            href={inCollection(collectionId, `/export/sale-sheet.pdf?${query(form)}`)}
            download
            leftSection={<IconDownload size={16} />}
          >
            {t('saleSheet.downloadPdf')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
