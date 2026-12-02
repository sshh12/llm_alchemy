// School-safety filter for daily-challenge TARGETS (scripts/lib/challenges.ts buildPools and
// scripts/check-challenges.ts). A target is a prompt every player sees ("make Murder"), so it
// must pass the name check and the challenge-only rules below. The name check (DENYLIST, ALLOWED,
// schoolSafety, isSchoolSafe) lives in src/shared/schoolSafety.ts, where the server uses it for
// the feed, and is re-exported here; its header has the bar, the matching rules and the words
// that are deliberately allowed.
//
// Emoji: EMOJI_DENY (tobacco, alcohol, coffin, headstone) denies a target whatever its name, with no
// false positive among the Nov 2026 candidates; EMOJI_REVIEW is a broader set with real false
// positives (Pirate ☠️, Medicine 💊, Laser 🔫), so it only feeds the generator's review printout.
import { cleanName, foldKey, nameKey } from "../../src/shared/names.ts";
import type { SafetyCategory, SafetyVerdict } from "../../src/shared/schoolSafety.ts";

export { ALLOWED, DENYLIST, isSchoolSafe, schoolSafety, type SafetyCategory, type SafetyVerdict } from "../../src/shared/schoolSafety.ts";

/**
 * Exact target names a human reviewer rejected, compared by foldKey(nameKey(name)). The fast fix
 * for a teacher-visible miss: add the name, then npm run db:check-challenges -- --fix
 * (it reports every stored day that uses one as broken, "challenge-deny", and re-picks them).
 * Elements stay fully playable; they are only never challenge targets.
 */
export const CHALLENGE_DENY: ReadonlySet<string> = new Set(
  [
    // The game's pub, alcoholic cider, a cocktail without alcohol (made almost only via Cocktail),
    // and a park of war and disaster memorials (Nov 2026 plan review). The words stay allowed.
    "Bar", "Cider", "Mocktail", "Memorial Park",
    // Names a teacher might object to seeing projected: romance and reproduction, religious
    // practice, disease, military acts and gear, adult media and finance, and adult abstractions
    // kids don't know. Army, Witch, Ghost and Skeleton stay allowed (policy).
    "Marriage", "Honeymoon", "Matchmaker", "Massage", "Parent", "Child", "Date",
    "Prayer", "Worship", "Scripture", "Belief", "Nirvana",
    "Outbreak", "Infection", "Infestation", "Vaccine",
    "Siege", "Mutiny", "Soldier", "Military Uniform", "Armored Vehicle", "Bunker",
    "Cryptocurrency", "Tabloid", "Paparazzi", "Cover-Up", "Social Media", "Influencer", "Fallout",
    "Bureaucracy", "Inflation",
    // Franchise and brand names (a daily target promotes them to every player, and missing art is
    // generated live): Amazon, Discord, Star Wars, DC, Toho, Terminator, Marvel, Skyrim.
    "Amazon", "Discord", "Jedi", "Sith", "Lightsaber", "Batmobile", "Aquaman", "Godzilla", "Terminator",
    "Sharknado", "Adamantium", "Dragonborn", "Jacuzzi",
    // Rollout review of the review-emoji list (2026-11-23): gore, weapons drawn as weapons (axe,
    // swords, gun, bomb), champagne imagery, and demons/religious objects. Medicine, Cure,
    // Antibiotic, Monster and Pendant stay allowed.
    "Blood", "Double-Axe", "Duel", "Laser", "Cannonball", "Bottle", "Glassware",
    "Pandemonium", "Underworld", "Bogeyman", "Altar", "Genesis",
  ].map((n: string) => foldKey(nameKey(n))),
);

export const isChallengeDenied = (name: string): boolean => CHALLENGE_DENY.has(foldKey(nameKey(name)));

/** Emoji compared without variation selectors ("⚰️" = "⚰"). */
export const emojiKey = (emoji: string): string => emoji.replace(/[\uFE0E\uFE0F]/g, "").trim();

/** Target emoji denied outright (tobacco, alcohol, coffin, headstone): no false positive in the Nov 2026 candidates. */
export const EMOJI_DENY: Readonly<Record<string, SafetyCategory>> = Object.fromEntries(
  (
    [
      ["🚬", "tobacco"],
      ["🍺", "alcohol"],
      ["🍻", "alcohol"],
      ["🍷", "alcohol"],
      ["🥃", "alcohol"],
      ["🍸", "alcohol"],
      ["⚰️", "death"],
      ["🪦", "death"],
    ] as const
  ).map(([e, c]) => [emojiKey(e), c]),
);

/** Emoji worth a human look (real false positives: Pirate ☠️, Medicine 💊, Laser 🔫, Bracelet 📿): review printout only. */
export const EMOJI_REVIEW: ReadonlySet<string> = new Set(
  ["☠️", "💊", "🔫", "📿", "🥂", "🍾", "💣", "⚔️", "🗡️", "🪓", "🪖", "👹", "😈", "🕉️", "🛐", "🩸", "💉"].map(emojiKey),
);

/** The EMOJI_DENY verdict for a target's emoji (null/empty emoji: ok here; the generator requires one separately). */
export function emojiSafety(emoji: string | null | undefined): SafetyVerdict {
  if (!emoji) return { ok: true };
  const category = EMOJI_DENY[emojiKey(emoji)];
  return category ? { ok: false, category, match: emoji } : { ok: true };
}

/**
 * Stems of denied words that also start harmless compounds (Warehouse, Swordfish, Deadlock), so
 * they are NOT matched automatically: the generator's review printout lists pool names with a
 * word that starts with one of them (and is longer), for a human to decide (add the compound to
 * DENYLIST, or leave it).
 */
export const COMPOUND_STEMS: readonly string[] = [
  "war", "sword", "gun", "bullet", "prison", "jail", "bomb", "grave", "coffin", "poison", "zombie", "corpse",
  "kill", "murder", "drug", "beer", "wine", "dead", "blood", "knife", "blade", "hell", "demon", "devil", "slave",
];

/** Words of `name` that start with a COMPOUND_STEMS stem and are 2+ letters longer (review list only). */
export function compoundHits(name: string): string[] {
  const out: string[] = [];
  for (const w of cleanName(name).toLowerCase().split(/[^a-z]+/)) {
    if (COMPOUND_STEMS.some((st) => w.length >= st.length + 2 && w.startsWith(st))) out.push(w);
  }
  return out;
}
