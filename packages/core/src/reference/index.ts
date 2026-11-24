export { mergeReference } from './merge.ts';
export {
  isReferenceKind,
  kindDef,
  REFERENCE_KINDS,
  type ReferenceKind,
  TABLE_KINDS,
} from './registry.ts';
export {
  createReference,
  deleteReference,
  followMerges,
  getReference,
  type InternalCreateOptions,
  type ListOptions,
  listReference,
  listTrashedReference,
  type RefContext,
  type RefRow,
  referenceUsage,
  resolveReference,
  restoreReference,
  updateReference,
} from './service.ts';
