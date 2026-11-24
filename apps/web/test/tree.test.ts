import { describe, expect, it } from 'vitest';
import { buildTree } from '../src/pages/LocationsPage.tsx';

describe('location tree', () => {
  it('groups children under parents and puts orphans at the top', () => {
    const tree = buildTree([
      { id: 'room', parentId: null },
      { id: 'shelf', parentId: 'room' },
      { id: 'box', parentId: 'shelf' },
      { id: 'orphan', parentId: 'gone' },
    ]);
    expect(tree.get('')).toEqual(['room', 'orphan']);
    expect(tree.get('room')).toEqual(['shelf']);
    expect(tree.get('shelf')).toEqual(['box']);
  });
});
