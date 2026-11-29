// Which RailTally decoder a JMRI roster entry has (roadmap 4.1b). JMRI names the decoder's
// family ("ESU LokSound 5", "Paragon 4") and model ("LokSound 5 nano DCC"); the decoder list
// holds families, with JMRI's spellings as aliases. The NMRA manufacturer ID (CV8) names the
// maker even when the family isn't on the list. Names only: nothing is copied from JMRI's
// decoder definition files (GPL).

import type { Db } from '@railtally/db';
import { nmraManufacturer } from '@railtally/shared';
import { resolveReference } from '../reference/service.ts';

export interface JmriDecoderInput {
  decoderFamily: string | null;
  decoderModel: string | null;
  decoderManufacturerId: number | null;
}

export interface JmriDecoderGuess {
  /** The decoder list entry, when the family (or model) is on it. */
  decoderModelId: string | null;
  /** Who made the decoder, from the NMRA manufacturer ID, when JMRI read it. */
  makerName: string | null;
}

export function resolveJmriDecoder(db: Db, collectionId: string, input: JmriDecoderInput): JmriDecoderGuess {
  const entry =
    resolveReference(db, collectionId, 'decoder_model', input.decoderFamily) ??
    resolveReference(db, collectionId, 'decoder_model', input.decoderModel);
  return {
    decoderModelId: entry?.id ?? null,
    makerName: nmraManufacturer(input.decoderManufacturerId)?.name ?? null,
  };
}
