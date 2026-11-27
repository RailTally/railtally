export { type GuessEntry, guessEntry } from './guess.ts';
export { mergeReference } from './merge.ts';
export {
  isReferenceKind,
  kindDef,
  REFERENCE_KINDS,
  type ReferenceKind,
  TABLE_KINDS,
} from './registry.ts';
export {
  applyRoadLookup,
  findRoadInList,
  parseRoadCandidates,
  type RoadCandidate,
  type RoadLookupResult,
  successorIds,
  type WdEntity,
  wikidataKey,
} from './road-lookup.ts';
export {
  createReference,
  deleteReference,
  followMerges,
  getReference,
  guessReference,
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
