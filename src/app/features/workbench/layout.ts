// DOM registry shared by the drag engine and workbench actions: the canvas element (for
// client → canvas coordinates), the library container (the "return to library" zone) and, while
// the Night Jar is on the workbench, its button (where its new elements fly out from, and what
// lights up under a dragged tile) and its round orb (the "leave it in the jar" zone). Both are
// null on every page without a jar, so nothing is ever over it there.
import type { Pt } from "../../lib/geometry.ts";
import { useCanvas } from "../../state/canvas.ts";
import { overOrb } from "./dropKind.ts";

export const layoutEls: { canvas: HTMLElement | null; library: HTMLElement | null; jar: HTMLElement | null; jarOrb: HTMLElement | null } = {
  canvas: null,
  library: null,
  jar: null,
  jarOrb: null,
};

export function canvasRect(): DOMRect | null {
  return layoutEls.canvas?.getBoundingClientRect() ?? null;
}

export function toCanvas(clientX: number, clientY: number, rect = canvasRect()): Pt {
  return rect ? { x: clientX - rect.left, y: clientY - rect.top } : { x: clientX, y: clientY };
}

export function overLibrary(clientX: number, clientY: number): boolean {
  const r = layoutEls.library?.getBoundingClientRect();
  return !!r && clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom;
}

/**
 * Whether the client point is over the Night Jar: its round orb and a few pixels around it
 * (dropKind.ts overOrb), not the caption or the margins of its button. Always false while no jar
 * is on the workbench.
 */
export function overJar(clientX: number, clientY: number): boolean {
  const orb = layoutEls.jarOrb;
  if (!orb) return false;
  // The orb grows while a tile is held over it (styles/jar.css). Its centre holds still, and
  // offsetWidth is its size at rest, so the zone does not move under the finger.
  const box = orb.getBoundingClientRect();
  return overOrb(clientX, clientY, { x: box.left + box.width / 2, y: box.top + box.height / 2, r: orb.offsetWidth / 2 });
}

/** The centre of the jar in canvas coordinates (where its new elements fly out from), or null without a jar. */
export function jarPoint(): Pt | null {
  const r = layoutEls.jar?.getBoundingClientRect();
  return r ? toCanvas(r.left + r.width / 2, r.top + r.height / 2) : null;
}

/** Where tiles fly in from / out to when moving between the library and the canvas. */
export function libraryEdge(): Pt {
  const { bounds, T } = useCanvas.getState();
  const c = canvasRect();
  const l = layoutEls.library?.getBoundingClientRect();
  if (!bounds || !c) return { x: 0, y: 0 };
  if (l && l.right <= c.left + 1) return { x: -T * 0.6, y: bounds.h / 2 }; // rail on the left
  return { x: bounds.w / 2, y: bounds.h + T * 0.6 }; // shelf below
}
