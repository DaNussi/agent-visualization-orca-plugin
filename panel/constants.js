// Timing shared by the scene, camera and renderer.

export const BEAM_FADE = 1400
export const DEFAULT_CALL_MS = 1200
export const GOLDEN = 2.399963229728653

// A call with no end yet counts as running for at most this long (a lost end must not spin forever).
export const RUN_MAX_MS = 10 * 60_000
// Calls started this close together are parallel calls of one turn; a later call ends a turn.
export const SUPERSEDED_MS = 2000
// Something started in the background keeps running after its call returns; how long to show it.
export const BACKGROUND_MS = 30_000
// A finished call's label lingers this long, so quick calls can still be read.
export const RUN_LINGER_MS = 1500

/** An agent that is done or waiting for you moves out of the way after this long without a call. */
export const PARK_AFTER_MS = 4000
/** One still marked working, but without a call for this long, moves out of the way too. */
export const PARK_STALE_MS = 120_000
