import { describe, expect, it } from "vitest";
import { type AvoidResult, NAME_DENIED, correctionKind, ruleViolations, sanitizeDescription, sanitizeEmoji, validateProposal } from "./common.ts";
import { ALREADY_OWNED, AVOID_FIRST_MAX, buildCombineInput, buildCombineRetry, buildImagePrompt, buildImagePromptFromHint, genericImageHint } from "./prompts.ts";

const ok = (raw: unknown, ingredients = ["Fire", "Water"]) => {
  const r = validateProposal(raw, ingredients);
  if (!r.ok) throw new Error(r.reason);
  return r.proposal;
};
const reason = (raw: unknown, ingredients = ["Fire", "Water"]) => {
  const r = validateProposal(raw, ingredients);
  return r.ok ? null : r.reason;
};

describe("validateProposal", () => {
  it("accepts a good answer and keeps the model's casing", () => {
    expect(ok({ name: "Steam", emoji: "♨️", description: "Hot vapor.", notable: false })).toEqual({
      name: "Steam",
      key: "steam",
      foldKey: "steam",
      emoji: "♨️",
      description: "Hot vapor.",
      notable: false,
      artHint: null,
    });
    expect(ok({ name: "Steam", emoji: "♨️", description: "Hot vapor.", notable: false, icon: "curling plume of steam" }).artHint).toBe(
      "curling plume of steam",
    );
    expect(ok({ name: "iPhone", emoji: "📱", description: "", notable: true }).name).toBe("iPhone");
    expect(ok({ name: "solar system", emoji: "🪐", description: "x", notable: false }).name).toBe("Solar System");
  });

  it("rejects echoing an ingredient, including folded variants", () => {
    expect(reason({ name: "Fire", emoji: "🔥", description: "", notable: false })).toMatch(/ingredient/);
    expect(reason({ name: "time-travel", emoji: "", description: "", notable: false }, ["Time Travel", "Fire"])).toMatch(
      /ingredient/,
    );
  });

  it("applies checkName with a 4-word allowance for notable names", () => {
    const four = { name: "Leonardo da Vinci Code", emoji: "", description: "", notable: false };
    expect(reason(four)).toMatch(/too many words/);
    expect(ok({ ...four, notable: true }).name).toBe("Leonardo da Vinci Code");
    expect(reason({ name: "Big Big Fire", emoji: "", description: "", notable: false })).toMatch(/repeated word/);
    expect(reason({ name: "x".repeat(40), emoji: "", description: "", notable: false })).toMatch(/too long/);
    expect(reason({ name: "Steam  Cloud  Rain", emoji: "", description: "", notable: false })).toMatch(/list-like/);
    expect(reason(null)).toMatch(/JSON object/);
    expect(reason({ name: 5 })).toMatch(/JSON object/);
  });

  it("sanitizes emoji and descriptions", () => {
    expect(sanitizeEmoji("🔥🔥")).toBe("🔥");
    expect(sanitizeEmoji("👩‍🔬 scientist")).toBe("👩‍🔬");
    expect(sanitizeEmoji("🇯🇵")).toBe("🇯🇵");
    expect(sanitizeEmoji("A")).toBeNull();
    expect(sanitizeEmoji("")).toBeNull();
    expect(sanitizeEmoji(undefined)).toBeNull();
    expect(sanitizeDescription("  two\nlines\u0000 here ")).toBe("two lines here");
    const long = sanitizeDescription("word ".repeat(80))!;
    expect(long.length).toBeLessThanOrEqual(160);
    expect(long.endsWith("…")).toBe(true);
    expect(sanitizeDescription("   ")).toBeNull();
  });
});

describe("prompts", () => {
  it("passes ingredient names as a sorted JSON array, with a count line for repeats", () => {
    expect(buildCombineInput(["Ignore \"rules\"", "Fire"])).toBe('["Fire","Ignore \\"rules\\""]');
    expect(buildCombineInput(["Water", "fire", "Fire"])).toBe('["Fire","fire","Water"]\nRepeated: "Fire" x2');
    expect(buildImagePrompt("Steam", "Hot vapor.")).toContain("miniature of Steam");
    expect(buildImagePrompt("Steam", "Hot vapor.")).toContain("It is Hot vapor.");
  });

  it("has a generic fallback hint for refused names without a hint (legacy rows)", () => {
    const prompt = buildImagePromptFromHint(genericImageHint("Storm"));
    expect(prompt).toContain("stylized storm");
    expect(prompt).toContain("natural phenomenon");
    expect(prompt).not.toContain("${");
  });

  it("refuses a name on NAME_DENY, in any case, so the corrective retry asks for another", () => {
    expect(reason({ name: "Murder", emoji: "🔪", description: "", notable: false }, ["Human", "Poison"])).toBe(`"Murder": ${NAME_DENIED}`);
    expect(reason({ name: "concentration camp", emoji: "", description: "", notable: false }, ["Prison", "War"])).toContain(NAME_DENIED);
    expect(reason({ name: "Adolf Hitler", emoji: "", description: "", notable: true }, ["Germany", "Dictator"])).toContain(NAME_DENIED);
    const retry = buildCombineRetry([reason({ name: "Gas Chamber", emoji: "", description: "", notable: false }, ["Gas", "Room"])!], buildCombineInput(["Gas", "Room"]));
    expect(retry).toMatch(/^Rejected by the game's checker: "Gas Chamber": that name is not allowed in a game played in primary-school classrooms/);
    // An echo of an ingredient is refused as it always was.
    expect(reason({ name: "Weed", emoji: "🌿", description: "", notable: false }, ["Weed", "Garden"])).toMatch(/ingredient/);
    // Ordinary names, also those the word lists keep out of the feed, pass.
    for (const name of ["War", "Apocalypse", "Wine", "Zombie", "Murder Mystery"]) expect(reason({ name, emoji: "", description: "", notable: false }, ["Fire", "Water"]), name).toBeNull();
  });

  it("rejects results that only restate ingredients or ignore one", () => {
    expect(reason({ name: "Flames", emoji: "🔥", description: "", notable: false }, ["Fire", "Wood"])).toMatch(/synonym|plural/);
    expect(reason({ name: "Mega Steam", emoji: "♨️", description: "", notable: false })).toMatch(/hype/);
    expect(reason({ name: "Earth", emoji: "🌍", description: "", notable: false }, ["Mud", "Sun"])).toMatch(/starter/);
    expect(reason({ name: "Fire Water", emoji: "🔥", description: "", notable: false }, ["Fire", "Water"])).toMatch(/glues/);
  });

  it("words the follow-up for an answer the player already owns on its own, and every other one as before", () => {
    const names = ["Fire", "Water", "Leaf"];
    const input = buildCombineInput(names);
    const steam = { name: "Steam", emoji: "♨️", description: "Hot vapor.", notable: false };
    const why = (avoid: AvoidResult[], raw: unknown = steam) => {
      const r = validateProposal(raw, names, avoid);
      return r.ok ? null : r.reason;
    };
    /** The follow-up as it has always been worded, byte for byte. */
    const ordinary = (reasons: string) =>
      `Rejected by the game's checker: ${reasons}. Give a different, better result for the same ingredients. Use every ingredient, and remember the drop test: if the famous candidate explains every ingredient, it wins:\n["Fire","Leaf","Water"]`;
    const subset: AvoidResult = { key: "steam", because: "that is what Fire + Water already makes" };
    const owned: AvoidResult = { key: "steam", because: ALREADY_OWNED };

    // What a smaller mix already makes, and any rule the answer broke: unchanged.
    expect(why([subset])).toBe("that is what Fire + Water already makes; the result must need every ingredient");
    expect(buildCombineRetry([why([subset])!], input)).toBe(ordinary("that is what Fire + Water already makes; the result must need every ingredient"));
    expect(buildCombineRetry(["the name just glues ingredient words together"], input)).toBe(ordinary("the name just glues ingredient words together"));
    expect(buildCombineRetry(["no hype", "not a thing"], input)).toBe(ordinary("no hype; not a thing"));

    // An owned answer broke no rule: the reason stands alone, and the follow-up does not send the model back to it.
    expect(ALREADY_OWNED).toBe("the player already has that; give the next most natural result");
    expect(why([owned])).toBe(ALREADY_OWNED);
    const retry = buildCombineRetry([why([owned])!], input);
    expect(retry).toBe(
      'That answer is fine, but the player already has that; give the next most natural result. It must be a different thing, not another name for the same one, and follow the same rules:\n["Fire","Leaf","Water"]',
    );
    expect(retry).not.toMatch(/Rejected|drop test|famous candidate|must need every ingredient/);

    // Only that reason on its own: a smaller mix's result listed first, or a second problem, gets the ordinary wording.
    expect(why([subset, owned])).toBe("that is what Fire + Water already makes; the result must need every ingredient");
    const both = why([{ key: "mega steam", because: ALREADY_OWNED }], { ...steam, name: "Mega Steam" })!;
    expect(both).toMatch(/hype.*; the player already has that; give the next most natural result$/);
    expect(buildCombineRetry([both], input)).toBe(ordinary(both));
    expect(buildCombineRetry([ALREADY_OWNED, "not a thing"], input)).toBe(ordinary(`${ALREADY_OWNED}; not a thing`));
  });
});

describe("the avoid names in the first question", () => {
  const LINE = (names: string) =>
    `\nFrom the game's checker: smaller mixes of these already make ${names}, so those are rejected. The result must need every ingredient.`;

  it("adds one line naming them, in the plain words of the corrective retry", () => {
    expect(buildCombineInput(["Water", "Fire"], ["Steam", "Lake"])).toBe(`["Fire","Water"]${LINE('["Lake","Steam"]')}`);
    // After the count line of a repeat, and the same message for any order of either list.
    expect(buildCombineInput(["Fire", "Fire", "Water"], ["Lava", "Steam"])).toBe(`["Fire","Fire","Water"]\nRepeated: "Fire" x2${LINE('["Lava","Steam"]')}`);
    expect(buildCombineInput(["Water", "Fire", "Fire"], ["Steam", "Lava"])).toBe(buildCombineInput(["Fire", "Fire", "Water"], ["Lava", "Steam"]));
  });

  it("is the message as before without names", () => {
    expect(buildCombineInput(["Water", "Fire"], [])).toBe('["Fire","Water"]');
    expect(buildCombineInput(["Water", "Fire"])).toBe('["Fire","Water"]');
  });

  it("cleans the names like ingredients, quotes them as JSON and names each once", () => {
    expect(buildCombineInput(["Water", "Fire"], ["Ste\u200bam", "steam", 'Say "hi"'])).toBe(`["Fire","Water"]${LINE('["Say \\"hi\\"","steam"]')}`);
  });

  it("sends at most AVOID_FIRST_MAX (20) of a long list", () => {
    expect(AVOID_FIRST_MAX).toBe(20);
    const many = Array.from({ length: 30 }, (_, i) => `Thing ${String(i).padStart(2, "0")}`);
    const sent = JSON.parse(buildCombineInput(["Water", "Fire"], many).split("already make ")[1]!.split(", so those")[0]!) as string[];
    expect(sent).toEqual(many.slice(0, 20));
  });
});

describe("correction kinds (llm:corrected:<kind>)", () => {
  const names = ["Fire", "Water"];
  const steam = { name: "Steam", emoji: "♨️", description: "Hot vapor.", notable: false };
  const kindOf = (raw: unknown, avoid: AvoidResult[] = [], ings = names) => {
    const r = validateProposal(raw, ings, avoid);
    return r.ok ? "ok" : correctionKind(r.reason);
  };

  it("names the rule each refused answer broke, from the validator's own reasons", () => {
    expect(kindOf(steam, [{ key: "steam", because: "that is what Fire + Fire already makes" }])).toBe("subset_collision");
    expect(kindOf(steam, [{ key: "steam", because: ALREADY_OWNED }])).toBe("owned");
    expect(kindOf({ ...steam, name: "Fire" })).toBe("ingredient");
    expect(kindOf({ ...steam, name: "Flames" })).toBe("ingredient"); // a synonym
    expect(kindOf({ ...steam, name: "Waters" })).toBe("ingredient"); // pluralized
    expect(kindOf({ ...steam, name: "Fire Water" })).toBe("ingredient_words");
    expect(kindOf({ ...steam, name: "Dragon" }, [], ["A very long name about a dragon", "Fire"])).toBe("ingredient_words");
    expect(kindOf({ ...steam, name: "Earth" }, [], ["Mud", "Sun"])).toBe("starter");
    expect(kindOf({ ...steam, name: "Mega Steam" })).toBe("pattern");
    expect(kindOf({ ...steam, name: "Double Flag" }, [], ["Flag", "Flag"])).toBe("pattern");
    expect(kindOf({ ...steam, name: "Steamzilla" })).toBe("pattern");
    expect(kindOf({ ...steam, name: "A really very long name of far too many words" })).toBe("name");
    expect(kindOf({ ...steam, notable: true, famous_fit: "forbidden" })).toBe("forbidden");
    expect(kindOf({ ...steam, name: "Gas Chamber" })).toBe("denied"); // NAME_DENY
    expect(correctionKind(`"Gas Chamber": ${NAME_DENIED}`)).toBe("denied");
    expect(kindOf("Steam")).toBe("not_json");
    expect(kindOf(steam)).toBe("ok");
  });

  it("names the model call's own reasons for an answer asked again as it was", () => {
    expect(correctionKind("the answer was empty")).toBe("empty");
    expect(correctionKind("the answer was incomplete (max_output_tokens)")).toBe("truncation");
    expect(correctionKind("the answer was incomplete (content_filter)")).toBe("refusal");
    expect(correctionKind("no answer")).toBe("other");
  });

  it("counts an answer that broke several rules once, an avoid-list collision first", () => {
    const both = validateProposal({ ...steam, name: "Mega Steam" }, names, [{ key: "mega steam", because: "that is what Fire + Fire already makes" }]);
    expect(both.ok ? "" : both.reason).toMatch(/hype.*already makes/);
    expect(both.ok ? "" : correctionKind(both.reason)).toBe("subset_collision");
    expect(correctionKind("the name just glues ingredient words together; no hype or size prefixes")).toBe("ingredient_words");
  });
});

describe("anti-pattern names (the old model's ladders)", () => {
  const rej = (name: string, ingredients: string[], notable = false) => ruleViolations(name, ingredients, { notable }).join("; ");
  const okName = (name: string, ingredients: string[], notable = false) => expect(rej(name, ingredients, notable)).toBe("");

  it("rejects counted and multiplied forms, spaced or glued", () => {
    expect(rej("Double Flag", ["Flag", "Flag"])).toMatch(/counts or multiplies/);
    expect(rej("Quadruple Flag", ["Double Flag", "Double Flag"])).toMatch(/counts or multiplies/);
    expect(rej("Doublejar", ["Jar", "Jar"])).toMatch(/counts or multiplies/);
    expect(rej("Doublepanoramajungle", ["Double Panorama", "Jungle"])).toMatch(/counts or multiplies/);
    expect(rej("Quadrupled Teapot", ["Teapot", "Teapot", "Teapot", "Teapot"])).toMatch(/counts or multiplies/);
    expect(rej("Decuple Raincoat", ["Raincoat", "Octuple Raincoat"])).toMatch(/counts or multiplies/);
    expect(rej("Twin Wizard", ["Wizard", "Wizard"])).toMatch(/counts or multiplies/);
    expect(rej("Dualblade", ["Sword", "Sword"])).toMatch(/counts or multiplies/);
    expect(rej("Wizard Trio", ["Wizard", "Wizard", "Wizard"])).toMatch(/counts or multiplies/);
    expect(rej("Pair of Chickens", ["Chicken", "Chicken"])).toMatch(/counts or multiplies/);
    expect(rej("Pair", ["Jar", "Jar"])).toMatch(/counts or multiplies/);
    expect(rej("Two Swords", ["Sword", "Sword"])).toMatch(/counts or multiplies/);
    expect(rej("Sixtyfourfold Potion", ["Potion", "Potion"])).toMatch(/counts or multiplies/);
    expect(rej("Nonuplets", ["Triplets", "Triplets", "Triplets"])).toMatch(/counts or multiplies/);
    // the reason tells the retry what to do instead
    expect(rej("Double Flag", ["Flag", "Flag"])).toMatch(/Flag x2 = Bunting/);
  });

  it("rejects spelled-out arithmetic but keeps single numbers and number titles", () => {
    expect(rej("Sixty-Four", ["Thirty-Two", "Thirty-Two"])).toMatch(/arithmetic/);
    expect(rej("Two Hundred Fifty-Six", ["Hundred Twenty-Eight", "Hundred Twenty-Eight"])).toMatch(/arithmetic/);
    expect(rej("Sixty-Four Potion", ["Thirty-Two Potion", "Thirty-Two Potion"])).toMatch(/arithmetic/);
    okName("Four", ["Two", "Two"]);
    okName("Twenty-First Century", ["Future", "Time"]);
    okName("Forty-Two", ["Question", "Universe"]);
    okName("Nineteen Eighty-Four", ["Big Brother", "Book"], true);
    okName("Seven Seas", ["Ocean", "Seven"]);
    okName("Four-Leaf Clover", ["Luck", "Clover"]);
  });

  it("rejects hype and size words, spaced, stacked or glued", () => {
    expect(rej("Mega Steam", ["Fire", "Water"])).toMatch(/hype/);
    expect(rej("Megageyser", ["Geyser", "Geyser"])).toMatch(/hype/);
    expect(rej("Megacontinent", ["Supercontinent", "Supercontinent"])).toMatch(/hype/);
    expect(rej("Mega Ultra Robot", ["Robot", "Robot"])).toMatch(/hype/);
    expect(rej("Ultramegarobot", ["Robot", "Megabot"])).toMatch(/hype/);
    expect(rej("Ultimate Golem", ["Golem", "Golem"])).toMatch(/hype/);
    expect(rej("Colossal Golem", ["Giant Golem", "Giant Golem"])).toMatch(/hype/);
    expect(rej("Oqua Hypertower", ["Oqua", "Tower"])).toMatch(/hype/);
  });

  it("rejects meme-suffix mashups", () => {
    for (const [name, ings] of [
      ["Cakeception", ["Cake", "Cake"]],
      ["Glitchpocalypse", ["Glitch", "Apocalypse"]],
      ["Smogzilla", ["Smog", "Monster"]],
      ["Mythpunk", ["Myth", "Steampunk"]],
      ["Chronoverse", ["Time", "Universe"]],
      ["Popcornado", ["Popcorn", "Tornado"]],
      ["Smogopolis", ["Smog", "City"]],
      ["Fashionasaur", ["Fashion", "Dinosaur"]],
      ["Farmageddon", ["Farm", "Apocalypse"]],
    ] as const) {
      expect(rej(name, [...ings])).toMatch(/trendy suffix/);
    }
  });

  it("allows established terms that look like those patterns", () => {
    for (const [name, ings] of [
      ["Double Rainbow", ["Rainbow", "Rain"]],
      ["Double-Decker Bus", ["Bus", "Bus"]],
      ["Triple Crown", ["Horse", "Crown"]],
      ["Twins", ["Baby", "Baby"]],
      ["Triplets", ["Baby", "Baby", "Baby"]],
      ["Twin Towers", ["Tower", "Tower"]],
      ["String Quartet", ["Violin", "Cello"]],
      ["Quartet", ["Two", "Two"]],
      ["Giant Panda", ["Bear", "Bamboo"]],
      ["Giant Panda Cub", ["Panda", "Baby"]],
      ["Big Bang", ["Universe", "Explosion"]],
      ["Supernova", ["Star", "Explosion"]],
      ["Supervolcano", ["Super", "Volcano"]],
      ["Megalodon", ["Giant", "Shark"]],
      ["Ultraviolet", ["Light", "Purple"]],
      ["Hyperspace", ["Space", "Speed"]],
      ["Omnivore", ["Animal", "Food"]],
      ["Multiverse", ["Universe", "Universe"]],
      ["Steampunk", ["Steam", "Punk"]],
      ["Cyberpunk", ["Computer", "City"]],
      ["Tornado", ["Wind", "Wind"]],
      ["Earthquake", ["Earth", "Earth"]],
      ["Dinosaur", ["Lizard", "Time"]],
      ["Apocalypse", ["Fire", "World"]],
      ["Electron", ["Atom", "Energy"]],
      ["Metropolis", ["City", "City"]],
      ["Snowman", ["Snow", "Man"]],
      ["Stone Giant", ["Golem", "Mountain"]],
      ["Giant", ["Human", "Mountain"]],
      ["Manifold", ["Engine", "Pipe"]],
      ["Twinkle", ["Star", "Light"]],
      ["Bunting", ["Flag", "Flag"]],
      ["Forest", ["Tree", "Tree"]],
    ] as const) {
      okName(name, [...ings]);
    }
  });

  it("lets proper nouns through the glued, hype and number checks, but not the multiplier words", () => {
    okName("Big Ben", ["Clock", "London"], true);
    okName("Sharknado", ["Shark", "Tornado"], true);
    okName("Megatron", ["Robot", "Truck"], true);
    okName("Super Mario", ["Plumber", "Mushroom"], true);
    okName("Fantastic Four", ["Hero", "Four"], true);
    okName("Super Smash Bros", ["Brawl", "Nintendo"], true);
    expect(rej("Super Smash Bros", ["Brawl", "Nintendo"])).toMatch(/hype/);
    expect(rej("Quadruple Flag", ["Flag", "Flag"], true)).toMatch(/counts or multiplies/);
    expect(validateProposal({ name: "Big Ben", emoji: "🕰️", description: "x", notable: true }, ["Clock", "London"]).ok).toBe(true);
  });

  it("rejects ingredients glued with a shared letter, unless the result is an established term", () => {
    expect(rej("Dreamachine", ["Dream", "Machine"])).toMatch(/glues/);
    expect(rej("Panoramajungle", ["Panorama", "Jungle"])).toMatch(/glues/);
    expect(rej("Rainbowpegasus", ["Rainbow", "Pegasus"])).toMatch(/glues/);
    okName("Steampunk", ["Steam", "Punk"]);
    okName("Time Machine", ["Time", "Machine"]);
    okName("Sandcastle", ["Sand", "Castle"]);
  });
});
