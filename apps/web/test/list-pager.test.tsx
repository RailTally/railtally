// @vitest-environment jsdom
// Under the item and order lists: which rows are shown, and a remembered page size (the maintainer, 2026-12-12).

import { fireEvent, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { clampPage, ListPager, usePageSize } from '../src/components/ListPager.tsx';
import { renderApp } from './render.tsx';

function Harness({ total, start = 1 }: { total: number; start?: number }) {
  const [size, setSize] = usePageSize();
  return <ListPager total={total} page={start} pageSize={size} onPage={onPage} onPageSize={setSize} />;
}
const onPage = vi.fn();
// jsdom has no scrollIntoView; Mantine's option list calls it when it opens.
Element.prototype.scrollIntoView ??= () => undefined;

describe('the list pager', () => {
  it('says which rows are shown on the last page', () => {
    localStorage.removeItem('railtally.pageSize');
    renderApp(<Harness total={69} start={2} />);
    expect(screen.getByText('Showing rows 51–69 of 69')).toBeTruthy();
  });

  it('remembers a new page size and goes back to page 1', async () => {
    localStorage.removeItem('railtally.pageSize');
    renderApp(<Harness total={69} />);
    fireEvent.click(screen.getByRole('combobox', { name: 'Rows per page' }));
    fireEvent.click(await screen.findByRole('option', { name: '100 per page' }));
    expect(localStorage.getItem('railtally.pageSize')).toBe('100');
    expect(onPage).toHaveBeenCalledWith(1);
    expect(await screen.findByText('Showing rows 1–69 of 69')).toBeTruthy();
  });

  it('never shows a page past the end when the list shrinks', () => {
    expect(clampPage(3, 69, 50)).toBe(2);
    expect(clampPage(2, 0, 50)).toBe(1);
  });
});
