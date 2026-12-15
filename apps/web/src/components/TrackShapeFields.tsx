// How a piece of track is counted, on the item form (data-model §13 2026-12-11 "Counted track"):
// a plain pack (pieces per pack), a variety pack (what each pack holds; opening one fills each
// piece's own Track page row) or one by one (an ordinary item, e.g. a turnout with its own notes).

import {
  ActionIcon,
  Button,
  Group,
  NumberInput,
  SegmentedControl,
  Select,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import { cleanText, normalizeCode } from '@railtally/core/normalize';
import { IconPlus, IconTrash } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api, inCollection } from '../lib/api.ts';
import type { ProductView } from '../lib/items.ts';

export type TrackKind = 'pack' | 'variety' | 'single';

export interface ContentRow {
  key: string;
  /** An existing track piece, or null for a new one named below. */
  productId: string | null;
  newName: string;
  newCatalogNumber: string;
  quantity: number;
}

export interface TrackShape {
  kind: TrackKind;
  piecesPerPack: number;
  contents: ContentRow[];
}

let next = 0;
export const newContentRow = (over: Partial<ContentRow> = {}): ContentRow => ({
  key: `row-${++next}`,
  productId: null,
  newName: '',
  newCatalogNumber: '',
  quantity: 1,
  ...over,
});

/** The shape a track item starts with: from its product when it has one. */
export function trackShapeOf(product: ProductView | null, trackingMode: 'unit' | 'lot' | null): TrackShape {
  const contents = (product?.contents ?? []).map((c) =>
    newContentRow({ productId: c.childProductId, quantity: c.quantity }),
  );
  return {
    kind: trackingMode === 'unit' ? 'single' : contents.length > 0 ? 'variety' : 'pack',
    piecesPerPack: product?.piecesPerPack ?? 1,
    contents,
  };
}

/** A variety pack's contents as the server takes them: picked pieces, or new ones by name. */
export function contentsBody(rows: ContentRow[]) {
  return rows.map((r) =>
    r.productId
      ? { childProductId: r.productId, quantity: r.quantity }
      : {
          newPiece: { name: r.newName.trim(), catalogNumber: r.newCatalogNumber.trim() || null },
          quantity: r.quantity,
        },
  );
}

export type TrackShapeError =
  | 'form.track.wholeNumber'
  | 'form.track.needContents'
  | 'form.track.pickOrName'
  | 'form.track.listedTwice';

/** What's wrong with the shape before saving, by field key; empty when it can be saved. */
export function trackShapeErrors(shape: TrackShape): Record<string, TrackShapeError> {
  const out: Record<string, TrackShapeError> = {};
  if (shape.kind === 'pack' && !(Number.isInteger(shape.piecesPerPack) && shape.piecesPerPack >= 1)) {
    out.piecesPerPack = 'form.track.wholeNumber';
  }
  if (shape.kind === 'variety') {
    if (shape.contents.length === 0) out.contents = 'form.track.needContents';
    for (const r of shape.contents) {
      if (!r.productId && !r.newName.trim()) out[`contents.${r.key}`] = 'form.track.pickOrName';
      if (!(Number.isInteger(r.quantity) && r.quantity >= 1))
        out[`contents.${r.key}.quantity`] = 'form.track.wholeNumber';
    }
    const picked = shape.contents.map((r) => r.productId).filter(Boolean);
    // New pieces are the same piece when their codes match as the server compares them (S29 and
    // S-29), or, without a code, their names do.
    const typed = shape.contents
      .filter((r) => !r.productId && r.newName.trim())
      .map((r) => {
        const code = normalizeCode(r.newCatalogNumber);
        return code ? `#${code}` : `=${cleanText(r.newName)}`;
      });
    if (new Set(picked).size !== picked.length || new Set(typed).size !== typed.length)
      out.contents = 'form.track.listedTwice';
  }
  return out;
}

export function TrackShapeFields(props: {
  collectionId: string;
  value: TrackShape;
  onChange: (v: TrackShape) => void;
  /** One by one is chosen only when adding; a saved item keeps how it's counted. */
  canChooseSingle: boolean;
  /** The product this item is (left out of its own contents). */
  productId: string | null;
  /** A catalog entry picked as it is: its pack size and contents can't be changed here. */
  locked?: boolean;
  errors?: Record<string, TrackShapeError>;
}) {
  const { t } = useTranslation('items');
  const { value, onChange } = props;
  const disabled = props.locked;
  const errors = props.errors ?? {};
  const errorText = (key: string) => {
    const e = errors[key];
    return e ? t(e) : undefined;
  };
  const pieces = useQuery({
    queryKey: [props.collectionId, 'products', 'track'],
    queryFn: async () =>
      (await api<{ items: ProductView[] }>(inCollection(props.collectionId, '/products?category=track&limit=500')))
        .items,
    enabled: value.kind === 'variety',
  });
  const pieceOptions = (pieces.data ?? [])
    .filter((p) => p.id !== props.productId)
    .map((p) => ({ value: p.id, label: [p.catalogNumberRaw, p.name].filter(Boolean).join(' · ') }));
  const setRow = (key: string, patch: Partial<ContentRow>) =>
    onChange({ ...value, contents: value.contents.map((r) => (r.key === key ? { ...r, ...patch } : r)) });
  // A picked entry is a plain or a variety pack already; adding it one by one is still a choice.
  const counted: TrackKind[] = props.locked ? [value.contents.length > 0 ? 'variety' : 'pack'] : ['pack', 'variety'];
  const kinds: TrackKind[] = props.canChooseSingle ? [...counted, 'single'] : counted;

  return (
    <Stack gap="xs">
      <Text size="sm" fw={500}>
        {t('form.track.howCounted')}
      </Text>
      <SegmentedControl
        aria-label={t('form.track.howCounted')}
        value={value.kind}
        onChange={(v) =>
          onChange({
            ...value,
            kind: v as TrackKind,
            contents:
              v === 'variety' && value.contents.length === 0 ? [newContentRow(), newContentRow()] : value.contents,
          })
        }
        data={kinds.map((k) => ({ value: k, label: t(`form.track.kind.${k}`) }))}
        fullWidth
      />
      <Text size="xs" c="dimmed">
        {t(`form.track.hint.${value.kind}`)}
      </Text>
      {value.kind === 'pack' && (
        <NumberInput
          label={t('form.track.piecesPerPack')}
          description={t('form.track.piecesPerPackHint')}
          min={1}
          max={10000}
          allowDecimal={false}
          value={value.piecesPerPack}
          onChange={(v) => onChange({ ...value, piecesPerPack: typeof v === 'number' ? v : 0 })}
          error={errorText('piecesPerPack')}
          disabled={disabled}
          maw={220}
        />
      )}
      {value.kind === 'variety' && (
        <Stack gap="xs">
          <Text size="sm" fw={500}>
            {t('form.track.contents')}
          </Text>
          {value.contents.map((r, i) => (
            <Group key={r.key} align="flex-start" gap="xs" wrap="nowrap">
              <NumberInput
                aria-label={t('form.track.howMany', { row: i + 1 })}
                min={1}
                max={10000}
                allowDecimal={false}
                value={r.quantity}
                onChange={(v) => setRow(r.key, { quantity: typeof v === 'number' ? v : 0 })}
                error={errorText(`contents.${r.key}.quantity`)}
                disabled={disabled}
                w={80}
              />
              <Text size="sm" mt={6}>
                ×
              </Text>
              <Stack gap={4} style={{ flex: 1 }}>
                <Select
                  aria-label={t('form.track.piece', { row: i + 1 })}
                  placeholder={t('form.track.newPiece')}
                  data={pieceOptions}
                  value={r.productId}
                  onChange={(v) => setRow(r.key, { productId: v })}
                  searchable
                  clearable
                  disabled={disabled}
                  error={errorText(`contents.${r.key}`)}
                />
                {!r.productId && (
                  <Group gap="xs" grow>
                    <TextInput
                      aria-label={t('form.track.newName', { row: i + 1 })}
                      placeholder={t('form.track.newNamePlaceholder')}
                      value={r.newName}
                      onChange={(e) => setRow(r.key, { newName: e.currentTarget.value })}
                      disabled={disabled}
                    />
                    <TextInput
                      aria-label={t('form.track.newCode', { row: i + 1 })}
                      placeholder={t('form.track.newCodePlaceholder')}
                      value={r.newCatalogNumber}
                      onChange={(e) => setRow(r.key, { newCatalogNumber: e.currentTarget.value })}
                      disabled={disabled}
                    />
                  </Group>
                )}
              </Stack>
              <ActionIcon
                variant="subtle"
                color="gray"
                mt={4}
                aria-label={t('form.track.removeRow', { row: i + 1 })}
                onClick={() => onChange({ ...value, contents: value.contents.filter((x) => x.key !== r.key) })}
                disabled={disabled}
              >
                <IconTrash size={16} />
              </ActionIcon>
            </Group>
          ))}
          {errors.contents && (
            <Text size="xs" c="red">
              {errorText('contents')}
            </Text>
          )}
          <Group>
            <Button
              variant="subtle"
              size="xs"
              leftSection={<IconPlus size={14} />}
              onClick={() => onChange({ ...value, contents: [...value.contents, newContentRow()] })}
              disabled={disabled}
            >
              {t('form.track.addRow')}
            </Button>
          </Group>
        </Stack>
      )}
    </Stack>
  );
}
