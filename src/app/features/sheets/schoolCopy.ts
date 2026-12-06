// Words and ordering for "Your school today" (the top-bar chip and the sheet), kept pure for tests.
import type { ElementId, SchoolElement, SchoolWall } from "../../../shared/api.ts";
import { formatCount } from "../../lib/format.ts";

const count = (n: number, one: string, many = `${one}s`): string => `${formatCount(n)} ${n === 1 ? one : many}`;

/** The chip's accessible name: "14 at school today". Its visible text ("14 at school") is part of it. */
export const schoolChipLabel = (players: number): string => `${formatCount(players)} at school today`;

/** "14 alchemists are mixing at your school today": the chip's tooltip and the sheet's first sentence. */
export const whoIsMixing = (players: number): string =>
  `${count(players, "alchemist")} ${players === 1 ? "is" : "are"} mixing at your school today`;

/** "14 alchemists are mixing at your school today. 212 discoveries, 9 world firsts." */
export function schoolSummary(wall: Pick<SchoolWall, "players" | "discoveries" | "firsts">): string {
  const who = `${whoIsMixing(wall.players)}.`;
  if (wall.discoveries === 0) return `${who} No discoveries yet.`;
  return `${who} ${count(wall.discoveries, "discovery", "discoveries")}, ${count(wall.firsts, "world first")}.`;
}

export interface WallTile {
  element: SchoolElement;
  /** The player has it: now (their library) or when the wall was loaded. */
  owned: boolean;
}

/** The wall's tiles: elements the player does not have first, each group newest first as sent. */
export function wallTiles(elements: readonly SchoolElement[], has: (id: ElementId) => boolean): WallTile[] {
  const tiles = elements.map((element) => ({ element, owned: element.owned || has(element.id) }));
  return [...tiles.filter((t) => !t.owned), ...tiles.filter((t) => t.owned)];
}
