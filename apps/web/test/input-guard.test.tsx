// @vitest-environment jsdom
// The money/date guard (Codex review 2026-12-08, W4, and its follow-ups): Save is refused while
// an amount or date box holds text that isn't one, instead of quietly saving the last good value.

import { Button } from '@mantine/core';
import { fireEvent, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { DayInput, InputGuard, type Money, MoneyInput, useInputGuard } from '../src/components/inputs.tsx';
import { renderApp } from './render.tsx';

/** A form like the app's: a price box (that can be hidden), a date box, and Save. */
function Form({
  onSave,
  startDay = '',
}: {
  onSave: (v: { price: Money | null; day: string }) => void;
  startDay?: string;
}) {
  const guard = useInputGuard();
  const [price, setPrice] = useState<Money | null>({ amountMinor: 1000, currency: 'USD' });
  const [day, setDay] = useState(startDay);
  const [showPrice, setShowPrice] = useState(true);
  return (
    <InputGuard value={guard}>
      {showPrice && <MoneyInput label="Price" currency="USD" value={price} onChange={setPrice} />}
      <DayInput label="Day" value={day} onChange={setDay} />
      <Button onClick={() => setShowPrice((s) => !s)}>Toggle</Button>
      <Button
        onClick={() => {
          if (guard.blocked()) return;
          onSave({ price, day });
        }}
      >
        Save
      </Button>
    </InputGuard>
  );
}

const type = (label: string, text: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value: text } });
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

describe('the input guard', () => {
  it('refuses Save while an amount is invalid, and saves the corrected one', async () => {
    const onSave = vi.fn();
    renderApp(<Form onSave={onSave} />);
    type('Price', 'abc');
    expect(screen.getByText('Enter an amount like 32.95')).toBeTruthy();
    click('Save');
    expect(onSave).not.toHaveBeenCalled();
    expect(await screen.findByText('Fix the boxes marked in red first.')).toBeTruthy();
    type('Price', '12.50');
    click('Save');
    expect(onSave).toHaveBeenCalledWith({ price: { amountMinor: 1250, currency: 'USD' }, day: '' });
  });

  it('a box hidden while invalid clears its amount instead of keeping an older one', () => {
    const onSave = vi.fn();
    renderApp(<Form onSave={onSave} />);
    type('Price', 'abc');
    click('Toggle'); // hidden (a mode switch)
    click('Save');
    expect(onSave).toHaveBeenCalledWith({ price: null, day: '' });
    click('Toggle'); // shown again: empty, not the old 10.00
    expect((screen.getByLabelText('Price') as HTMLInputElement).value).toBe('');
  });

  it('marks a date that is not a real day, even one held by the form (30 February)', () => {
    const onSave = vi.fn();
    renderApp(<Form onSave={onSave} startDay="2026-02-30" />);
    click('Save');
    expect(onSave).not.toHaveBeenCalled();
    type('Day', '2026-02-28');
    click('Save');
    expect(onSave).toHaveBeenCalledWith({ price: { amountMinor: 1000, currency: 'USD' }, day: '2026-02-28' });
  });
});
