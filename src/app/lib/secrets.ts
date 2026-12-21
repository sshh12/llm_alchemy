// Lab secrets: hidden easter eggs. Mix an element with itself and, for some of them, the whole
// workbench does something for a few seconds: two Volcanoes shake it, two Black Holes swallow it.
// The game never says which ones, so they travel by word of mouth ("put two volcanoes together").
//
// One rule, so it can be said in a sentence and is true on every screen: EVERY ingredient is the
// SAME element, and that element has a secret. The mix itself answers exactly as it always does.
// Elements with a secret: the list below, and always today's challenge targets (with their own
// emoji raining down when the list has nothing better).
//
// It is a picture only (features/workbench/SecretLayer.tsx, styles/secrets.css): no tile really
// moves, nothing waits for it, there is no sound and nothing flashes. With reduced motion only a
// soft tint and the note show. Off without a deploy: meta row 'secrets:off' (server/game/made.ts).
//
// Popular doubles left out on purpose, as the yardstick for whether secrets spread between desks
// (.analytics/CHECKIN.md): Wall, Bricks, Merger, Metropolis, Collision, Intersection, Partition,
// History, Distance, Warehouse, Range, Pile. And the five starters: everyone doubles those.
import type { DailyChallengeDTO, ElementDTO, ElementId } from "../../shared/api.ts";
import { nameKey } from "../../shared/names.ts";
import { KEYS, readJSON, writeJSON } from "./storage.ts";

export const SECRET_EFFECTS = ["quake", "swallow", "whirl", "float", "wave", "night", "ghost", "flip", "rainbow", "grow", "dance", "rain", "cross"] as const;
export type SecretEffect = (typeof SECRET_EFFECTS)[number];

/** How long each effect lasts (ms); the style sheet's animations fit inside it. */
export const SECRET_MS: Readonly<Record<SecretEffect, number>> = {
  quake: 2_600,
  swallow: 3_600,
  whirl: 4_200,
  float: 5_500,
  wave: 5_500,
  night: 6_000,
  ghost: 5_500,
  flip: 4_000,
  rainbow: 5_000,
  grow: 3_600,
  dance: 4_800,
  rain: 5_500,
  cross: 5_500,
};

/** Effect to element names. The bits that rain or cross are the element's own emoji. */
const LIST: Readonly<Record<SecretEffect, string>> = {
  quake:
    "Volcano, Super-Volcano, Supervolcano, Eruption, Mega-Eruption, Volcanic Eruption, Earthquake, Quake, Landslide, Avalanche, Mountain, Canyon, Caldera, " +
    "Explosion, Big Bang, Crash, Shockwave, Cataclysm, Catastrophe, Destruction, Disaster, Rubble, Continent, Supercontinent, Land, Erosion, Monster, Giant, Thunder",
  swallow: "Black Hole, Blackhole, Singularity, Void, Abyss, Vacuum, Wormhole, Portal, Annihilation, Quicksand",
  whirl:
    "Tornado, Hurricane, Cyclone, Waterspout, Storm, Supercell, Gale, Wind, Breeze, Chaos, Propeller, Windmill, Sandstorm, Whirlpool, Vortex, Mixture, " +
    "Amalgamation, Steampunk, Wheel, Fan",
  float: "Balloon, Hot Air Balloon, Space, Outer Space, Orbit, Space Station, Astronaut, Cloud, Dream, Dreamscape, Cosmos, Bubble, Feather, Kite, Satellite, Gravity, Steam",
  wave:
    "Ocean, Sea, Flood, Tsunami, River, Wave, Lake, Bay, Beach, Seashore, Seaside, Waterway, Atlantis, Swamp, Bayou, Mudflat, Marsh, Reservoir, Archipelago, " +
    "Island, Desert Island, Lost City, Aqueduct, Iceberg",
  night: "Night, Midnight, Dusk, Eclipse, Shadow, Moon, Star, Galaxy, Universe, Multiverse, Nebula, Supernova, Constellation, Planetarium, Observatory, Telescope, Darkness, Light Show, Asteroid Belt",
  ghost: "Ghost, Phantom, Spirit, Fog, Dense Fog, Mist, Haze, Smog, Smoke, Mirage, Pollution, Invisibility, Ghost Town, Haunted House, Curse, Siren, Glass",
  flip: "Time Machine, Paradox, Inception, Eternity, Infinity, Mirror, Reflection, Acrobat, Twins, Duplicate, Reincarnation, Rebirth, Fate, Enigma, Rollercoaster, Roller Coaster",
  rainbow: "Rainbow, Double Rainbow, Spectrum, Kaleidoscope, Prism, Aurora, Watercolor, Spray Paint, Paint, Color, Mural, Harmony, Opal, Unicorn",
  grow: "Life, Evolution, Growth, Accumulation, Amplification, Intensity, Power, Mega, Megacity, Megatower, Titan, Jungle, Forest, Garden, Abundance",
  dance: "Music, Song, Disco, Dance, Party, Celebration, Festivity, Festival, Carnival, Concert, Band, Quartet, Octet, Trumpet, Robot, Android, Karaoke, Rave, Orchestra, Puppet, Wedding",
  rain:
    "Snow, Snowman, Snowflake, Winter, Blizzard, Whiteout, Rain, Storm Cloud, Ice Cream, Ice Cream Cone, Pizza, Pancake, Cotton Candy, Candy, Chocolate, Cake, Cookie, Donut, Taco, " +
    "Burger, Hamburger, Popcorn, Banana, Apple, Egg, Bacon, Cheese, Crouton, Stew, Tea, Coffee, Coffeehouse, Birthday, Treasure, Gold, Diamond, Jewelry, Money, Trophy, Medal, Award, " +
    "Love, Heart, Flower, Blossom, Meadow, Flowerpot, Weeping Willow, Tree, Christmas, Christmas Tree, Gift, Present, Fossil, Archaeology, Bone, Bee, Butterfly, Book, Library, Knowledge, " +
    "Star Shower, Meteor, Meteor Shower, Asteroid, Lava, Inferno, Flame, Wildfire, Spark, Glitter, Fusion, Lightning, Electricity, Geyser, Supergeyser, Sand, Desert, Mud, Clay, Pottery, " +
    "Puzzle, Confetti, Fireworks, Firework, Sweat, Decay, Autumn, Seasons, Dice, Easter, Halloween, Pumpkin",
  cross:
    "Dragon, Hydra, Phoenix, Dinosaur, T-Rex, Whale, Shark, Fish, Octopus, Turtle, Cat, Dog, Horse, Cow, Pig, Chicken, Duck, Penguin, Snail, Panther, Lion, Tiger, Bear, Wolf, Elephant, " +
    "Monkey, Frog, Snake, Bird, Eagle, Owl, Herd, Train, Rocket, Starship, Spaceship, Space Fleet, UFO, Alien, Ship, Steamship, Pirate, Pirate Ship, Submarine, Submersible, Boat, Fleet, Fire Truck, " +
    "Car, Bus, Race Car, Traffic Jam, Airplane, Pilot, Helicopter, Bicycle, Santa, Santa Claus, Mermaid, Archmage, Wizard, Witch, Ninja, Knight, Vampire, Zombie, Superhero, Human, Hockey",
};

const BY_NAME: ReadonlyMap<string, SecretEffect> = new Map(
  SECRET_EFFECTS.flatMap((effect) => LIST[effect].split(", ").map((name) => [nameKey(name), effect] as const)),
);

/** Every listed name with its effect (tests). */
export const listedSecrets = (): ReadonlyMap<string, SecretEffect> => BY_NAME;

export interface Secret {
  effect: SecretEffect;
  /** What rains or crosses. */
  emoji: string;
  /** The element's key: what "found" is counted by. */
  key: string;
}

/** The secret of a mix, or null: all of it the same element, and that element has one. */
export function secretOf(
  ids: readonly ElementId[],
  elements: Readonly<Record<ElementId, Pick<ElementDTO, "name" | "emoji"> | undefined>>,
  challenge: Pick<DailyChallengeDTO, "targets"> | null,
): Secret | null {
  const id = ids[0];
  if (id === undefined || ids.length < 2 || ids.some((other) => other !== id)) return null;
  const el = elements[id];
  if (!el) return null;
  const key = nameKey(el.name);
  const effect = BY_NAME.get(key) ?? (challenge?.targets.some((t) => t.element.id === id) ? "rain" : undefined);
  return effect ? { effect, emoji: el.emoji || "✨", key } : null;
}

// ------------------------------------------------------------------ found on this browser

/** The secrets found on this browser, oldest first. */
export function secretsFound(): string[] {
  const raw = readJSON<unknown>(KEYS.secrets, []);
  return Array.isArray(raw) ? raw.filter((k): k is string => typeof k === "string") : [];
}

/** Remember a secret. Resolves how many are found now, or null when it was known already. */
export function noteSecret(key: string): number | null {
  const found = secretsFound();
  if (found.includes(key)) return null;
  writeJSON(KEYS.secrets, [...found, key].slice(-1_000));
  return found.length + 1;
}

/** The note after a secret found for the first time. */
export const secretText = (n: number): string => (n === 1 ? "You found a lab secret! There are lots more." : `Lab secret found! That's ${n} so far.`);
