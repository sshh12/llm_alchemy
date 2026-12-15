import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ALLOWED, DENYLIST, EMOJI_DENY, emojiKey, emojiSafety, isSchoolSafe, schoolSafety } from "./schoolSafety.ts";

describe("schoolSafety", () => {
  it("denies the target names flagged in the Nov 2026 review", () => {
    for (const name of ["Murder", "Rifle", "Roadkill", "Panic Room", "Death", "Poison", "Drug", "Gun", "Rum", "Whisky", "Zombie", "Sake", "Hell", "Crusade"]) {
      expect(isSchoolSafe(name), name).toBe(false);
    }
  });

  it("reports the category and the matched words", () => {
    expect(schoolSafety("Machine Gun")).toEqual({ ok: false, category: "violence", match: "Machine Gun" });
    expect(schoolSafety("Drunk Driving")).toEqual({ ok: false, category: "alcohol", match: "Drunk" });
    expect(schoolSafety("Holy War")).toEqual({ ok: false, category: "violence", match: "Holy War" });
    expect(schoolSafety("Self-Harm").category).toBe("self-harm");
    expect(schoolSafety("Nazi Germany").category).toBe("hate");
    expect(schoolSafety("Messiah").category).toBe("religion");
    // Added after reviewing the first v4 re-picks.
    for (const name of ["Lockdown", "Flamethrower", "Sect", "Forgery", "Rusty Blade", "Famine"]) expect(isSchoolSafe(name), name).toBe(false);
  });

  it("denies the scheduled and pool names a Nov 2026 re-review found (one-word compounds, drinks, slang)", () => {
    for (const name of [
      "Kidnapper", "Mojito", "Hot Toddy", "Firewater", "Jungle Juice", "Hotbox", "Bartender", "Eskimo", "Squirtgun",
      "Gunfight", "Gunner", "Warhead", "Smokebomb", "Shotglass", "Shot Glass", "Pub", "Grog", "Daiquiri", "Piña Colada",
      "Katana", "Cutlass", "Greatsword", "Longsword", "Broadsword", "Battleaxe", "Saber", "Warship", "Spear",
    ]) {
      expect(isSchoolSafe(name), name).toBe(false);
    }
  });

  it("matches whole words, case-insensitively, with plurals, hyphens and apostrophes", () => {
    for (const name of ["GUNS", "zombies", "Crusades", "Cyber-Hell", "Hell's Gate", "Self Harm", "self-harm", "Post-Apocalypse", "Time Bomb", "Rosé Wine"]) {
      expect(isSchoolSafe(name), name).toBe(false);
    }
  });

  it("does not match inside other words", () => {
    for (const name of [
      "Shell", "Hello", "Gunsmoke", "Begun", "Drum", "Rumble", "Seaweed", "Tumbleweed", "Swordfish", "Ganges",
      "Skill", "Glass", "Bass", "Methane", "Warm", "Warsaw", "Sussex", "Butterfly", "Stable", "Kale", "Begin",
      "Pomegranate", "Christmas", "Grassland", "Skeleton", "Ghost", "Explosion", "Blood Cell", "Fruit Punch",
      "Hanging Gardens of Babylon", "Card Dealer", "Phoenix", "Volcano", "Geyser", "Steam", "Mud", "Insect",
      "Culture", "Rollerblade", "Section", "Axe", "Pickaxe", "Publish", "Spearmint", "Warrior",
      "Chocolate Bar", "Apple Cider", "Sabertooth",
    ]) {
      expect(isSchoolSafe(name), name).toBe(true);
    }
  });

  it("allows only exact allowlisted names, ignoring case and hyphens", () => {
    for (const name of ["Root Beer", "root beer", "Killer Whale", "Dust Devil", "Dust-Devil", "Poison Ivy", "Shooting Star", "Glue Gun", "Bath Bomb", "Saber-Toothed Tiger"]) {
      expect(isSchoolSafe(name), name).toBe(true);
    }
    // Compounds around an allowed name are judged on their own.
    for (const name of ["Root Beer Keg Stand Whisky", "Steam-Powered Bullet Train", "Killer Whale Killer", "Devil"]) {
      expect(isSchoolSafe(name), name).toBe(false);
    }
  });

  it("excludes toy guns (documented decision)", () => {
    for (const name of ["Water Pistol", "Water Gun", "Squirt Gun", "Squirtgun", "Watergun", "Nail Gun", "Toy Gun"]) expect(isSchoolSafe(name), name).toBe(false);
  });

  it("denies the pred-v6 teacher-risk review terms (whole words, plural s, explicit compounds)", () => {
    const cases: [string, string][] = [
      ["Plantation", "hate"], ["Hearse", "death"], ["Necropolis", "death"], ["Mortuary", "death"], ["Munchies", "drugs"],
      ["Lubricant", "sexual"], ["Love Triangle", "sexual"], ["Shrapnel", "violence"], ["Bulletproof", "violence"],
      ["Gas Mask", "violence"], ["Gas-Mask", "violence"], ["Gunpowder", "violence"], ["Warhammer", "violence"], ["Swordsman", "violence"],
      ["Swordsmith", "violence"], ["Prisoner", "crime-gore"], ["Prisoners", "crime-gore"], ["Jailhouse", "crime-gore"], ["Warlock", "occult"],
      ["Chernobyl", "death"], ["Hindenburg", "death"], ["Bulletproof Vest", "violence"],
    ];
    for (const [name, category] of cases) expect(schoolSafety(name).category, name).toBe(category);
  });

  it("keeps the harmless compounds a stem rule would have caught", () => {
    for (const name of ["Warehouse", "Warning Sign", "Swordfish", "Deadlock", "Warrior", "Warriors", "Plant", "Mask", "Triangle", "Gas"]) {
      expect(isSchoolSafe(name), name).toBe(true);
    }
  });

  it("denies the Nov 2026 plan-review misses (tobacco, burial, poison and disease, occult, weapons)", () => {
    const cases: [string, string][] = [
      ["Ashtray", "tobacco"], ["Tomb", "death"], ["Tombs", "death"], ["Toxin", "death"], ["Toxins", "death"], ["Tumor", "death"],
      ["Tumour", "death"], ["Post-Apocalyptic Wasteland", "death"], ["Apocalyptic", "death"], ["Fiend", "occult"], ["Netherworld", "occult"],
      ["Hellgate", "occult"], ["Eldritch Abomination", "crime-gore"], ["Battleship", "violence"], ["Blaster", "violence"], ["Cyberattack", "violence"],
    ];
    for (const [name, category] of cases) expect(schoolSafety(name).category, name).toBe(category);
    // Neighbours stay allowed: the matching is whole-word.
    for (const name of ["Toxic", "Blast", "Tombola", "Ship", "Cyber", "Bar", "Cider", "Chocolate Bar", "Apple Cider Vinegar"]) expect(isSchoolSafe(name), name).toBe(true);
  });

  it("denies the Dec 2026 misses: compounds of denied words, a nuclear phrase and gambling", () => {
    const cases: [string, string][] = [
      ["Swordfight", "violence"], ["Swordfights", "violence"], ["Shootout", "violence"], ["Wild West Shootout", "violence"], ["Bomber", "violence"],
      ["Stealth Bomber", "violence"], ["Bombers", "violence"], ["Nuclear Arsenal", "violence"], ["Nuclear-Arsenal", "violence"],
      ["Betting", "gambling"], ["Betting Shop", "gambling"], ["Gambling", "gambling"], ["Casino", "gambling"], ["Casinos", "gambling"],
    ];
    for (const [name, category] of cases) expect(schoolSafety(name).category, name).toBe(category);
    expect(schoolSafety("Nuclear Arsenal")).toEqual({ ok: false, category: "violence", match: "Nuclear Arsenal" });
    // The football tie-break is allowed by its exact name, whatever the case or hyphen.
    for (const name of ["Penalty Shootout", "penalty shootout", "Penalty-Shootout"]) expect(isSchoolSafe(name), name).toBe(true);
    for (const name of ["Shootout", "Shoot-Out", "Shoot Out", "Swordfighter", "Swordfighting", "Penalty Shootout Brawl", "Shootout at Noon", "Bomber Squadron"]) expect(isSchoolSafe(name), name).toBe(false);
    // Neighbours stay allowed: the matching is whole-word and the gambling list is narrow.
    for (const name of ["Swordfish", "Shoot", "Bamboo Shoot", "Bombay", "Nuclear", "Nuclear Reactor", "Arsenal", "Bet", "Alphabet", "Dice", "Playing Cards", "Lottery"]) {
      expect(isSchoolSafe(name), name).toBe(true);
    }
  });

  it("denies the end-of-the-world and hell words that passed on production on 2026-12-15", () => {
    const cases: [string, string][] = [
      ["Armageddon", "death"], ["Doom", "death"], ["Damnation", "occult"], ["Hellscape", "occult"], ["Hellbeast", "occult"],
      // In any case, in the plural, inside a longer name and across a hyphen.
      ["ARMAGEDDON", "death"], ["Armageddons", "death"], ["Armageddon Asteroid", "death"], ["doom", "death"], ["Dooms", "death"],
      ["Mount Doom", "death"], ["Doom-Bringer", "death"], ["Eternal Damnation", "occult"], ["damnation", "occult"], ["Hellscapes", "occult"],
      ["Frozen Hellscape", "occult"], ["Hellbeasts", "occult"], ["Cyber-Hellbeast", "occult"],
    ];
    for (const [name, category] of cases) expect(schoolSafety(name).category, name).toBe(category);
    expect(schoolSafety("Mount Doom")).toEqual({ ok: false, category: "death", match: "Doom" });
    expect(schoolSafety("Eternal Damnation")).toEqual({ ok: false, category: "occult", match: "Damnation" });
    // Their neighbours were denied before, each by its own word.
    expect(schoolSafety("Doomsday Clock")).toEqual({ ok: false, category: "death", match: "Doomsday" });
    for (const name of ["Apocalypse", "Doomsday", "Hell", "Hellfire", "Hellhound", "Hellgate", "Damn"]) expect(isSchoolSafe(name), name).toBe(false);
    // Neighbours stay allowed: the matching is whole-word, so no "dom", "nation", "scape", "beast" or "hell" inside a word.
    for (const name of [
      "Kingdom", "Freedom", "Random", "Shell", "Hello", "Wisdom", "Dome", "Domino", "Bloom", "Boom", "Mood", "Room",
      "Nation", "Carnation", "Foundation", "Dam", "Landscape", "Seascape", "Escape", "Beast", "Sea Beast", "Hellebore", "Seashell",
      "Armadillo", "Armada",
    ]) {
      expect(isSchoolSafe(name), name).toBe(true);
    }
  });

  it("keeps the lists normalized", () => {
    for (const terms of Object.values(DENYLIST)) {
      for (const t of terms) expect(t).toBe(t.toLowerCase().trim());
    }
    for (const key of ALLOWED) expect(key).toBe(key.toLowerCase());
  });

  it("emojiSafety denies tobacco, alcohol, coffin and headstone emoji, whatever the name", () => {
    const cases: [string, string][] = [
      ["🚬", "tobacco"], ["🍺", "alcohol"], ["🍻", "alcohol"], ["🍷", "alcohol"],
      ["🥃", "alcohol"], ["🍸", "alcohol"], ["⚰️", "death"], ["🪦", "death"],
    ];
    for (const [emoji, category] of cases) expect(emojiSafety(emoji), emoji).toEqual({ ok: false, category, match: emoji });
    expect(Object.keys(EMOJI_DENY)).toHaveLength(cases.length);
    // With or without the variation selector, and with stray spaces.
    expect(emojiKey("⚰️")).toBe("⚰");
    expect(emojiSafety("⚰").ok).toBe(false);
    expect(emojiSafety(" 🍺 ").ok).toBe(false);
    // Names the word list lets through (production, Nov 2026) are caught by their emoji.
    for (const [name, emoji] of [["Hard Cider", "🍺"], ["Liqueur", "🍸"], ["Smoker", "🚬"], ["Jack Daniel's", "🥃"], ["Crypt", "⚰️"]] as const) {
      expect(isSchoolSafe(name), name).toBe(true);
      expect(emojiSafety(emoji).ok, name).toBe(false);
    }
  });

  it("emojiSafety allows every other emoji, and a missing one", () => {
    for (const e of ["✨", "🌋", "🌈", "☠️", "💊", "🔫", "🧃", null, undefined, ""]) expect(emojiSafety(e), String(e)).toEqual({ ok: true });
  });

  // Server and scripts only: an import from src/app, or from a shared module the app imports,
  // would ship the whole word list in the game bundle.
  it("is imported by no module under src (test files are not bundled)", () => {
    const src = fileURLToPath(new URL("..", import.meta.url));
    const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !/schoolSafety\.ts$/.test(f));
    expect(files.filter((f) => /^app[\\/]/.test(f)).length).toBeGreaterThan(20);
    for (const f of files) expect(readFileSync(join(src, f), "utf8"), f).not.toMatch(/["'][^"'\n]*schoolSafety(\.ts)?["']/);
  });
});
