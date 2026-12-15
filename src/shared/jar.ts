// The Night Jar: the numbers and the one rule the server (server/game/jar.ts) and the client
// (src/app/features/workbench/NightJar.tsx) must agree on.

/** The jar appears once the library holds this many elements, the five starters included (the first goal). */
export const JAR_MIN_LIBRARY = 25;

/** New elements a jar holds when it is opened on a later day. One more comes out at once when it is planted. */
export const JAR_GROWS = 3;

/**
 * Whether a jar planted on local day `setDay` can be opened on local day `today` (both
 * "YYYY-MM-DD"): on any later day, with no limit. Days compare as text.
 */
export const jarReady = (setDay: string | null, today: string): boolean => setDay !== null && today > setDay;
