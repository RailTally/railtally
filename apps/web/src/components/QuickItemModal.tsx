// A short "new item" form used from inside an order (decided 2026-11-25: items can be
// picked or created inline). It asks only what identifies the item; everything else is
// filled in later on the item's own page. An existing product with the same maker and
// catalog number is reused rather than duplicated.

import { Button, Group, Modal, SegmentedControl, Select, Stack, Text, TextInput } from '@mantine/core';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiError, api, inCollection } from '../lib/api.ts';
import type { ItemView, ProductView } from '../lib/items.ts';
import { categoryOptions } from '../lib/labels.ts';
import type { Category } from '../lib/queries.ts';
import { ReferenceSelect } from './ReferenceSelect.tsx';

const ROAD_CATEGORIES: Category[] = ['locomotive', 'rolling_stock'];

export function QuickItemModal({
  opened,
  collectionId,
  acquiredOn,
  defaultStatus,
  onClose,
  onCreated,
}: {
  opened: boolean;
  collectionId: string;
  /** The order date, used as the item's acquired date. */
  acquiredOn: string;
  defaultStatus: 'owned' | 'preordered';
  onClose: () => void;
  onCreated: (itemId: string) => void;
}) {
  const queryClient = useQueryClient();
  const [category, setCategory] = useState<Category>('rolling_stock');
  const [manufacturerId, setManufacturerId] = useState<string | null>(null);
  const [catalogNumber, setCatalogNumber] = useState('');
  const [name, setName] = useState('');
  const [scaleId, setScaleId] = useState<string | null>(null);
  const [roadNameId, setRoadNameId] = useState<string | null>(null);
  const [roadNumber, setRoadNumber] = useState('');
  const [status, setStatus] = useState<'owned' | 'preordered'>(defaultStatus);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    setManufacturerId(null);
    setCatalogNumber('');
    setName('');
    setRoadNameId(null);
    setRoadNumber('');
    setStatus(defaultStatus);
    setError(null);
  };

  const save = async () => {
    const catalog = catalogNumber.trim();
    if (!manufacturerId && !catalog && !name.trim()) {
      setError('Give it a name, or a maker and catalog number');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      let productId: string | null = null;
      if (manufacturerId && catalog) {
        const found = await api<{ items: ProductView[] }>(
          inCollection(
            collectionId,
            `/products?manufacturerId=${manufacturerId}&catalogNumber=${encodeURIComponent(catalog)}`,
          ),
        );
        productId = found.items.find((p) => p.category === category)?.id ?? null;
      }
      if (!productId && (manufacturerId || catalog)) {
        if (!name.trim()) {
          setError('Give the model a name too (for example "GP38-2")');
          return;
        }
        productId = (
          await api<{ product: ProductView }>(inCollection(collectionId, '/products'), {
            method: 'POST',
            body: {
              category,
              name: name.trim(),
              manufacturerId,
              catalogNumber: catalog || null,
              scaleId,
              factoryRoadNameId: ROAD_CATEGORIES.includes(category) ? roadNameId : null,
              factoryRoadNumber: ROAD_CATEGORIES.includes(category) ? roadNumber.trim() || null : null,
            },
          })
        ).product.id;
      }
      const created = await api<ItemView>(inCollection(collectionId, '/items'), {
        method: 'POST',
        body: {
          ...(productId ? { productId } : { category, name: name.trim() }),
          status,
          acquired: status === 'owned' ? { on: acquiredOn, precision: 'day' } : null,
        },
      });
      await queryClient.invalidateQueries({ queryKey: [collectionId, 'items'] });
      reset();
      onCreated(created.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not add it.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      opened={opened}
      onClose={() => {
        reset();
        onClose();
      }}
      title="New item on this order"
    >
      <Stack>
        <Group grow align="flex-start">
          <Select
            label="Category"
            data={categoryOptions()}
            value={category}
            allowDeselect={false}
            onChange={(v) => setCategory((v ?? 'rolling_stock') as Category)}
          />
          <ReferenceSelect
            collectionId={collectionId}
            kind="scale"
            label="Scale"
            mine
            value={scaleId}
            onChange={setScaleId}
          />
        </Group>
        <Group grow align="flex-start">
          <ReferenceSelect
            collectionId={collectionId}
            kind="manufacturer"
            label="Maker"
            category={category}
            value={manufacturerId}
            onChange={setManufacturerId}
          />
          <TextInput
            label="Catalog #"
            value={catalogNumber}
            onChange={(e) => setCatalogNumber(e.currentTarget.value)}
          />
        </Group>
        <TextInput
          label="Model or name"
          placeholder="e.g. 40' PS-1 boxcar"
          value={name}
          onChange={(e) => setName(e.currentTarget.value)}
        />
        {ROAD_CATEGORIES.includes(category) && (
          <Group grow align="flex-start">
            <ReferenceSelect
              collectionId={collectionId}
              kind="road_name"
              label="Road name"
              mine
              value={roadNameId}
              onChange={setRoadNameId}
            />
            <TextInput label="Road number" value={roadNumber} onChange={(e) => setRoadNumber(e.currentTarget.value)} />
          </Group>
        )}
        <SegmentedControl
          data={[
            { value: 'owned', label: 'Owned' },
            { value: 'preordered', label: 'Preordered' },
          ]}
          value={status}
          onChange={(v) => setStatus(v as 'owned' | 'preordered')}
        />
        <Text size="xs" c="dimmed">
          Condition, location, photos and the rest can be added on the item's page later.
        </Text>
        {error && (
          <Text c="red" size="sm">
            {error}
          </Text>
        )}
        <Group justify="flex-end">
          <Button
            variant="default"
            onClick={() => {
              reset();
              onClose();
            }}
          >
            Cancel
          </Button>
          <Button loading={busy} onClick={save}>
            Add to order
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
