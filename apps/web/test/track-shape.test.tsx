// @vitest-environment jsdom
// How track is counted on the item form (§13 2026-12-11): a pack of pieces, a variety pack or
// one by one.

import { fireEvent, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
  type TrackShape,
  TrackShapeFields,
  trackShapeErrors,
  trackShapeOf,
} from '../src/components/TrackShapeFields.tsx';
import type { ProductView } from '../src/lib/items.ts';
import { renderApp } from './render.tsx';

const json = (data: unknown) =>
  Promise.resolve(new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } }));

const S29 = { id: 's29', name: '29mm straight', catalogNumberRaw: 'S29', category: 'track' } as ProductView;

function Harness(props: {
  start: TrackShape;
  locked?: boolean;
  canChooseSingle?: boolean;
  seen: (s: TrackShape) => void;
}) {
  const [shape, setShape] = useState(props.start);
  return (
    <TrackShapeFields
      collectionId="c1"
      value={shape}
      onChange={(s) => {
        setShape(s);
        props.seen(s);
      }}
      canChooseSingle={props.canChooseSingle ?? true}
      productId={null}
      locked={props.locked}
    />
  );
}

describe('how track is counted', () => {
  it('starts from the product: a variety pack when it has contents', () => {
    expect(trackShapeOf(null, 'lot')).toMatchObject({ kind: 'pack', piecesPerPack: 1, contents: [] });
    const pack = {
      piecesPerPack: 1,
      contents: [{ childProductId: 's29', quantity: 4, childName: 'S29', childCategory: 'track' }],
    } as ProductView;
    expect(trackShapeOf(pack, 'lot')).toMatchObject({ kind: 'variety', contents: [{ productId: 's29', quantity: 4 }] });
    expect(trackShapeOf(pack, 'unit').kind).toBe('single');
  });

  it('says what is missing before saving', () => {
    expect(trackShapeErrors({ kind: 'pack', piecesPerPack: 0, contents: [] })).toEqual({
      piecesPerPack: 'form.track.wholeNumber',
    });
    expect(trackShapeErrors({ kind: 'variety', piecesPerPack: 1, contents: [] })).toEqual({
      contents: 'form.track.needContents',
    });
    const twice = trackShapeErrors({
      kind: 'variety',
      piecesPerPack: 1,
      contents: [
        { key: 'a', productId: 's29', newName: '', newCatalogNumber: '', quantity: 2 },
        { key: 'b', productId: 's29', newName: '', newCatalogNumber: '', quantity: 2 },
        { key: 'c', productId: null, newName: '', newCatalogNumber: '', quantity: 1 },
      ],
    });
    expect(twice).toEqual({ contents: 'form.track.listedTwice', 'contents.c': 'form.track.pickOrName' });
    // Two new pieces with the same code as the server compares them, or the same name without one.
    const row = (key: string, newName: string, newCatalogNumber: string) => ({
      key,
      productId: null,
      newName,
      newCatalogNumber,
      quantity: 1,
    });
    const shape = (...contents: ReturnType<typeof row>[]) => ({ kind: 'variety' as const, piecesPerPack: 1, contents });
    expect(trackShapeErrors(shape(row('a', '29mm', 'S29'), row('b', '29mm straight', 'S-29')))).toEqual({
      contents: 'form.track.listedTwice',
    });
    expect(trackShapeErrors(shape(row('a', 'S45 ', ''), row('b', ' S45', '')))).toEqual({
      contents: 'form.track.listedTwice',
    });
    expect(trackShapeErrors(shape(row('a', 'S29', 'S29'), row('b', 'S29', 'S45')))).toEqual({});
  });

  it('a pack of pieces asks how many are in the box', () => {
    const seen = vi.fn();
    renderApp(<Harness start={{ kind: 'pack', piecesPerPack: 1, contents: [] }} seen={seen} />);
    const input = screen.getByLabelText(/Pieces per pack/);
    fireEvent.change(input, { target: { value: '4' } });
    expect(seen).toHaveBeenLastCalledWith(expect.objectContaining({ piecesPerPack: 4 }));
  });

  it('a variety pack lists pieces, picked or typed new', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => (url.includes('/products?category=track') ? json({ items: [S29] }) : json({}))),
    );
    const seen = vi.fn();
    renderApp(<Harness start={{ kind: 'pack', piecesPerPack: 4, contents: [] }} seen={seen} />);
    fireEvent.click(screen.getByText('Variety pack'));
    expect(seen).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'variety' }));
    expect(screen.getAllByLabelText(/^How many, row/)).toHaveLength(2);
    fireEvent.change(screen.getByLabelText('New piece name, row 1'), { target: { value: '45mm straight' } });
    fireEvent.change(screen.getByLabelText('New piece product number, row 1'), { target: { value: 'S45.5' } });
    const last = seen.mock.calls.at(-1)?.[0] as TrackShape;
    expect(last.contents[0]).toMatchObject({ productId: null, newName: '45mm straight', newCatalogNumber: 'S45.5' });
    fireEvent.click(screen.getByLabelText('Remove row 2'));
    const after = seen.mock.calls.at(-1)?.[0] as TrackShape | undefined;
    expect(after?.contents).toHaveLength(1);
  });

  it('a picked catalog entry keeps its own kind; one by one stays a choice when adding', () => {
    const seen = vi.fn();
    renderApp(<Harness start={{ kind: 'pack', piecesPerPack: 4, contents: [] }} locked seen={seen} />);
    expect(screen.queryByText('Variety pack')).toBeNull();
    expect(screen.getByText('One by one')).toBeTruthy();
    expect((screen.getByLabelText(/Pieces per pack/) as HTMLInputElement).disabled).toBe(true);
  });
});
