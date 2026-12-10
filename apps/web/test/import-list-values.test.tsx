// @vitest-environment jsdom
// Import preview: the sheet's own words in Category, Status and DCC columns can be given a meaning.

import { fireEvent, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { type ListValue, ListValues } from '../src/components/ImportListValues.tsx';
import { renderApp } from './render.tsx';

const VALUES: ListValue[] = [
  { field: 'status', raw: 'Got it', count: 3, value: null, how: 'unknown' },
  { field: 'category', raw: 'Loco', count: 2, value: 'locomotive', how: 'guessed' },
  { field: 'category', raw: 'Shed', count: 1, value: null, how: 'unknown' },
];
const DEFAULTS = { category: 'rolling_stock', status: 'owned' } as const;

describe('the list values panel', () => {
  it('shows the values not understood first, and the rest on request', () => {
    renderApp(<ListValues values={VALUES} defaults={DEFAULTS} onPick={() => {}} />);
    expect(screen.getByText("2 values RailTally didn't understand")).toBeTruthy();
    expect(screen.getByText('Got it')).toBeTruthy();
    expect(screen.getByText('Shed')).toBeTruthy();
    expect(screen.queryByText('Loco')).toBeNull();
    // Not understood: nothing chosen yet.
    expect((screen.getByRole('combobox', { name: 'What "Shed" means' }) as HTMLInputElement).value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Show all 3 values' }));
    expect(screen.getByText('Loco')).toBeTruthy();
    expect((screen.getByRole('combobox', { name: 'What "Loco" means' }) as HTMLInputElement).value).toBe('Locomotive');
  });

  it('sends the meaning chosen for a text', () => {
    const onPick = vi.fn();
    renderApp(<ListValues values={VALUES} defaults={DEFAULTS} onPick={onPick} />);
    fireEvent.click(screen.getByRole('combobox', { name: 'What "Shed" means' }));
    fireEvent.click(screen.getByRole('option', { name: 'Structure' }));
    expect(onPick).toHaveBeenCalledWith('category', 'Shed', 'structure');
    // Choosing the default is a choice too.
    fireEvent.click(screen.getByRole('combobox', { name: 'What "Got it" means' }));
    fireEvent.click(screen.getByRole('option', { name: 'Default (Owned)' }));
    expect(onPick).toHaveBeenCalledWith('status', 'Got it', null);
  });
});
