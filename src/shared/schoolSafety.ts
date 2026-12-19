// School-safety check for an element's NAME and its EMOJI, for the places that show an element
// to players who did not make it: daily-challenge targets (scripts/lib/schoolSafety.ts re-exports
// this and adds the challenge-only rules), the "fresh from the lab" feed (server/game/players.ts
// recentElements), the "Your school today" wall (server/game/school.ts) and what the Night Jar
// gives (server/game/jar.ts giveable, which adds one emoji rule of its own). A large share of
// players are under-13 classrooms on school iPads and Chromebooks, where one teacher-visible name
// ("make Murder", or Murder in the feed) can get the site blocked for a whole district. So the
// bar is "fine to project in a primary-school classroom", and when in doubt an element is
// excluded: that only shrinks a candidate pool or skips a feed row or a wall tile; the element
// itself stays fully playable.
//
// Emoji: EMOJI_DENY (tobacco, alcohol, coffin, headstone) excludes an element whatever its name
// ("Hard Cider" with a beer mug, "Smoker" with a cigarette): the emoji is the tile's picture
// until its art is painted, and the name list misses most alcohol and tobacco names.
//
// Server and scripts only. Never import this from src/app: the game bundle would then carry the
// whole word list to every player's browser (schoolSafety.test.ts checks that nothing does).
//
// Matching: each term is a whole word or phrase, case-insensitive, at word boundaries, with an
// optional plural "s" ("Gun" and "Guns" but not "Gunsmoke" or "Begun"; "Hell" but not "Shell";
// no "es", which turned "Gang" into "Ganges"). Spaces in a phrase also match a hyphen
// ("Self Harm" = "Self-Harm"). Compounds written as one word must be listed on their own
// ("shotgun", "roadkill", "gunpowder"), as must irregular plurals ("knives"); COMPOUND_STEMS in
// scripts/lib/schoolSafety.ts only feeds a human review list.
//
// Deliberately NOT denied, because the plain meaning is everyday or school content and the
// denied phrases around them catch the bad uses: blood (biology; "bloody", "bloodshed",
// "blood diamond" are denied), explosion, nuclear, army, tank, cannonball, skeleton, skull,
// ghost, witch, god/angel/heaven/temple (mythology and landmarks), punch (the drink), hanging
// (gardens, baskets), dealer (cards, art), die (dice), axe (a woodcutting tool; "battleaxe" is
// denied), bar (chocolate, iron), cider (apple juice in the US). The game's own "Bar" and "Cider"
// elements are the pub and the drink (Alcohol + Apple, a beer emoji), so those exact names are in
// CHALLENGE_DENY (scripts/lib/schoolSafety.ts, challenge targets only) instead; the words stay
// allowed in other names.
//
// ALLOWED: a short list of exact full names whose flagged word has a different, harmless meaning
// there (a soda, an animal, a plant, a tool, a geology term, a football tie-break). Decision on
// toy guns: "Water Pistol", "Water Gun", "Squirt Gun" and the like are NOT allowed: many schools
// apply zero-tolerance rules to toy guns too, and the pools are big enough to lose them. Add a
// name only when it is unambiguous to a 7-year-old and to a teacher reading over their shoulder.
//
// NAME_DENY: the opposite of ALLOWED, and stronger than the word lists. A short list of exact full
// names a teacher would object to seeing in a child's lab at all (not only in a feed or as a
// target), read by hand. A name on it is never given to anyone: the model's answer is refused
// (server/ai/common.ts validateProposal), a recipe that makes it is asked again
// (server/game/combine.ts), and players who already hold it no longer see it (isNameDenied, used
// wherever an element is shown). Nothing is deleted: take a name off the list and every tile with
// it comes back. See docs/ARCHITECTURE.md, "Names a teacher would object to".
import { cleanName, foldKey, nameKey } from "./names.ts";

export type SafetyCategory =
  | "violence"
  | "death"
  | "drugs"
  | "alcohol"
  | "tobacco"
  | "sexual"
  | "hate"
  | "religion"
  | "self-harm"
  | "crime-gore"
  | "occult"
  | "gambling"
  | "profanity";

/** Denied whole words/phrases per category (lowercase; see the matching rules above). */
export const DENYLIST: Record<SafetyCategory, readonly string[]> = {
  violence: [
    "gun", "handgun", "shotgun", "gunshot", "gunfire", "gunman", "machine gun", "firearm", "rifle", "pistol",
    "revolver", "musket", "bullet", "ammo", "ammunition", "grenade", "bomb", "nuke", "missile", "bazooka",
    "rocket launcher", "landmine", "land mine", "torpedo", "sniper", "shooting", "shooter", "assault", "weapon",
    "cannon", "sword", "dagger", "knife", "knives", "machete", "switchblade", "bayonet", "war", "warfare",
    "warzone", "battle", "battlefield", "bloodshed", "massacre", "slaughter", "combat", "attack", "violence",
    "violent", "stab", "explosive", "dynamite", "tnt", "c4", "napalm", "conquest", "flamethrower", "crossbow",
    "blade", "nuclear explosion", "nuclear fallout", "mushroom cloud",
    // One-word compounds (the plural "s" is the only suffix matched; see the top).
    "squirtgun", "watergun", "raygun", "gunfight", "gunner", "gunslinger", "gunpoint", "gunboat", "warhead",
    "warship", "warlord", "warplane", "smokebomb", "firebomb", "stinkbomb",
    // Swords and other hand weapons, like "sword" and "blade" above.
    "katana", "cutlass", "longsword", "greatsword", "broadsword", "shortsword", "saber", "sabre", "scimitar",
    "rapier", "battleaxe", "spear", "halberd",
    // US schools run "lockdown" drills for armed intruders.
    "lockdown",
    // Religious wars.
    "crusade", "crusader", "inquisition", "holy war", "jihad",
    // Teacher-risk review for the pred-v6 generator (Nov 2026): war gear and one-word compounds
    // of denied words. Listed explicitly (no stem rule): a stem rule would also hit Warehouse,
    // Warning Sign, Swordfish and Deadlock.
    "shrapnel", "bulletproof", "gas mask", "gunpowder", "warhammer", "swordsman", "swordsmen", "swordsmith",
    // Nov 2026 plan review: compounds of denied words ("battle", "attack") and a ray gun.
    "battleship", "blaster", "cyberattack",
    // Dec 2026: more compounds the whole-word match let through ("sword", "shooting", "bomb" are
    // denied) and one more nuclear phrase. "Penalty Shootout" and "Bomber Jacket" are in ALLOWED.
    "swordfight", "swordfighter", "swordfighting", "shootout", "shoot out", "bomber", "nuclear arsenal",
  ],
  death: [
    "death", "dead", "dying", "deadly", "kill", "killer", "killing", "killed", "murder", "murderer", "assassin",
    "assassination", "execution", "executioner", "homicide", "corpse", "carcass", "cadaver", "zombie", "undead",
    "grave", "graveyard", "gravestone", "tombstone", "coffin", "casket", "funeral", "cemetery", "morgue",
    "grim reaper", "reaper", "poison", "poisoned", "poisoning", "guillotine", "gallows", "noose",
    "electric chair", "doomsday", "apocalypse", "plague", "black death", "famine", "pandemic", "cancer",
    "hearse", "necropolis", "mortuary",
    // Named real-world mass-casualty disasters.
    "chernobyl", "hindenburg",
    // Nov 2026 plan review: burial ("coffin" and "grave" are denied), poison and cancer synonyms,
    // and "apocalyptic", which the whole-word "apocalypse" does not catch ("Post-Apocalyptic").
    "tomb", "toxin", "tumor", "tumour", "apocalyptic",
    // Dec 2026: the end of the world again. "doomsday" and "apocalypse" are denied, and as whole
    // words they do not catch these two, which passed on production on 2026-12-15.
    "armageddon", "doom",
  ],
  drugs: [
    "drug", "cocaine", "heroin", "meth", "methamphetamine", "marijuana", "cannabis", "weed", "opium", "opioid",
    "narcotic", "overdose", "lsd", "ecstasy", "stoner", "pot leaf", "hotbox", "bong", "munchies",
  ],
  alcohol: [
    "alcohol", "alcoholic", "beer", "wine", "whisky", "whiskey", "vodka", "rum", "gin", "tequila", "sake",
    "champagne", "cocktail", "liquor", "brandy", "bourbon", "scotch", "mead", "ale", "lager", "moonshine",
    "booze", "drunk", "hangover", "brewery", "distillery", "margarita", "martini", "sangria", "absinthe",
    "bar fight", "mojito", "daiquiri", "pina colada", "toddy", "grog", "keg", "jungle juice", "pub", "tavern",
    "saloon", "bartender", "shot glass", "shotglass",
    // Drink slang and an ethnic slur at once.
    "firewater",
  ],
  tobacco: ["tobacco", "cigarette", "cigar", "nicotine", "vape", "vaping", "hookah", "ashtray"],
  sexual: [
    "sex", "sexy", "porn", "nude", "naked", "stripper", "prostitute", "hooker", "condom", "erotic", "orgasm",
    "brothel", "lingerie", "boob", "penis", "vagina", "seduction", "lust", "playboy", "fetish", "viagra", "harem",
    "lubricant", "love triangle",
  ],
  hate: [
    "nazi", "hitler", "swastika", "kkk", "terrorist", "terrorism", "terror", "genocide", "holocaust", "racist",
    "racism", "slave", "slavery", "supremacist", "supremacy", "fascist", "fascism", "extremist", "dictator",
    "blood diamond", "plantation",
    // Ethnic slurs that read as plain words.
    "eskimo",
  ],
  // Sacred figures: "make <prophet>" by mixing elements is offensive to some families.
  religion: ["messiah", "prophet", "jesus", "christ", "allah", "muhammad", "mohammed", "crucifixion", "cult", "sect"],
  "self-harm": ["suicide", "suicidal", "self harm"],
  "crime-gore": [
    "roadkill", "gore", "gory", "bloody", "bloodbath", "guts", "decapitation", "dismemberment", "mutilation",
    "torture", "carnage", "cannibal", "cannibalism", "crime", "criminal", "robbery", "robber", "heist", "kidnap",
    "kidnapping", "kidnapper", "hostage", "arson", "arsonist", "gangster", "gang", "thug", "mafia", "cartel", "prison",
    "jail", "mugshot", "panic room", "forgery", "prisoner", "jailhouse",
    "abomination",
  ],
  occult: [
    "hell", "hellfire", "hellhound", "satan", "satanic", "lucifer", "demon", "devil", "antichrist", "occult", "ouija", "exorcism", "warlock",
    // Demon and underworld synonyms (Nov 2026 plan review).
    "fiend", "netherworld", "hellgate",
    // Dec 2026: more of hell. "hell" and "hellfire" are denied, and "damn" is under profanity;
    // as whole words they do not catch these three, which passed on production on 2026-12-15.
    "damnation", "hellscape", "hellbeast",
  ],
  // Kept narrow (Dec 2026): the activity and its venue. Bet, dice, cards and lottery stay allowed.
  gambling: ["betting", "gambling", "casino"],
  profanity: ["damn", "crap", "shit", "fuck", "ass", "bitch", "bastard", "piss", "butt", "poop", "fart"],
};

/**
 * Exact full names (compared by foldKey(nameKey(name)), so case, hyphens and apostrophes do not
 * matter) that are allowed although they contain a denied word.
 */
export const ALLOWED: ReadonlySet<string> = new Set(
  [
    // Drinks without alcohol, food, tools.
    "Root Beer", "Root Beer Float", "Ginger Beer", "Ginger Ale", "Shrimp Cocktail", "Fruit Cocktail",
    "Scotch Tape", "Scotch Egg", "Cotton Gin", "Glue Gun", "Hot Glue Gun", "Paint Stripper", "Wire Stripper",
    "Bath Bomb", "Bullet Train", "Blade of Grass", "Grass Blade",
    // Animals, plants, weather, geology, geography.
    "Killer Whale", "Pistol Shrimp", "Tasmanian Devil", "Dust Devil", "Steam Devil", "Poison Ivy", "Poison Oak",
    "Poison Dart Frog", "Corpse Flower", "Lava Bomb", "Volcanic Bomb", "Dead Sea", "Shooting Star", "Shooting Stars",
    "Saber-Toothed Tiger", "Sabre-Toothed Tiger", "Saber-Tooth Tiger", "Sabre-Tooth Tiger", "Saber-Toothed Cat",
    // Sport and clothing.
    "Penalty Shootout", "Penalty Shootouts", "Bomber Jacket", "Bomber Jackets",
  ].map((n) => foldKey(nameKey(n))),
);

/**
 * Exact full names that are never given to a player and are hidden from the labs that hold them
 * (compared by foldKey(nameKey(name)), so case, hyphens and apostrophes do not matter; "Nazi
 * Flag" or "Murder Mystery" are other names and are not on it). Read by hand in Dec 2026 from the
 * names players held on production, with the number of holders in
 * .analytics/2026-12-18/review/work-build/deny-list.tsv. The bar is a teacher who sees the tile
 * on a classroom screen and objects to the game, not a word that has a harmless meaning
 * elsewhere: War, Apocalypse, Zombie, Wine, Beer, Poison, Prison and Satan stay, as do history
 * names like Fascism, Dictator and Holocaust Museum. Each entry is a decision about one name: add
 * one only when it is clearly wrong for a primary-school classroom, and never by a pattern.
 * "Weed" is not on it: on production it is a garden weed (🌿, Earth + Dandelion, an ingredient of
 * Seaweed, Garden, Flower and Grass), and Cannabis Oil covers the drug.
 */
export const NAME_DENY: ReadonlySet<string> = new Set(
  [
    // The Holocaust and Nazi Germany, as things to make.
    "Auschwitz", "Concentration Camp", "Gas Chamber", "Third Reich", "Adolf Hitler", "Hitler", "Swastika", "Nazi",
    "Nazi Germany", "Gestapo", "Holocaust",
    // Other hatred and atrocity.
    "Genocide", "KKK", "Ku Klux Klan", "Slave", "Slavery",
    // Killing, self-harm and the ways to do them.
    "Murder", "Serial Killer", "Suicide", "Hanging", "Noose", "Overdose",
    // Crimes and weapons against people.
    "Hostage", "Terrorist", "Bioweapon", "Biological Weapon", "Chemical Weapon", "Poison Gas",
    // Drugs and tobacco. Plain alcohol nouns (Beer, Wine) are allowed by the owner's rule.
    "Cannabis Oil", "Synthetic Drug", "Methamphetamine", "Drug Cartel", "Cigarette Butt",
    // Sex and the body, for an under-13 classroom.
    "Lubricant", "Seduction", "Lingerie", "Condom", "Penis", "Vagina", "Orgasm", "Pornography",
  ].map((n) => foldKey(nameKey(n))),
);

/**
 * The forms of a folded name that are read as that name: itself, without a leading "the", and
 * each of those without a plural "s" or "es" ("The Holocaust", "Nazis", "Hostages"). Still one
 * name each, not a pattern: "Nazi Flags" is "nazi flag", which is not on the list.
 */
function nameForms(key: string): string[] {
  const bare = key.startsWith("the ") ? key.slice(4) : key;
  return [key, bare].flatMap((k) => [k, ...(k.endsWith("es") ? [k.slice(0, -2)] : []), ...(k.endsWith("s") ? [k.slice(0, -1)] : [])]);
}

/** Whether `name` is on NAME_DENY (also as "the ..." or a plural): never given, and hidden from every lab and every list that shows elements. */
export const isNameDenied = (name: string): boolean => nameForms(foldKey(nameKey(name))).some((form) => NAME_DENY.has(form));

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const termSource = (term: string) => escape(term).replace(/[ -]/g, "[\\s-]+");

const CATEGORY_RES = (Object.entries(DENYLIST) as [SafetyCategory, readonly string[]][]).map(([category, terms]) => ({
  category,
  // Longest first so "machine gun" reports as itself rather than "gun".
  re: new RegExp(`\\b(?:${[...terms].sort((a, b) => b.length - a.length).map(termSource).join("|")})s?\\b`, "i"),
}));

export interface SafetyVerdict {
  ok: boolean;
  category?: SafetyCategory;
  /** The denied word or phrase as it appears in the name. */
  match?: string;
  /** The whole name is on NAME_DENY (no category: the list is read by hand, not by word). */
  denied?: true;
}

/** Whether `name` is fine to show to an under-13 classroom (see top). A NAME_DENY name never is. */
export function schoolSafety(name: string): SafetyVerdict {
  if (isNameDenied(name)) return { ok: false, denied: true, match: cleanName(name) };
  if (ALLOWED.has(foldKey(nameKey(name)))) return { ok: true };
  const clean = cleanName(name); // diacritics folded: "Rosé Wine" is matched as "Rose Wine"
  for (const { category, re } of CATEGORY_RES) {
    const m = re.exec(clean);
    if (m) return { ok: false, category, match: m[0] };
  }
  return { ok: true };
}

export const isSchoolSafe = (name: string): boolean => schoolSafety(name).ok;

/** Emoji compared without variation selectors ("⚰️" = "⚰"). */
export const emojiKey = (emoji: string): string => emoji.replace(/[\uFE0E\uFE0F]/g, "").trim();

/** Emoji denied outright (tobacco, alcohol, coffin, headstone): no false positive in the Nov 2026 challenge candidates. */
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

/** The EMOJI_DENY verdict for an element's emoji (null/empty emoji: ok here; the challenge generator requires one separately). */
export function emojiSafety(emoji: string | null | undefined): SafetyVerdict {
  if (!emoji) return { ok: true };
  const category = EMOJI_DENY[emojiKey(emoji)];
  return category ? { ok: false, category, match: emoji } : { ok: true };
}
