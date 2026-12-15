// The workbench store and the Night Jar's box: tiles resting where the jar appears move out
// from under it, Tidy lays its rows around it, a tile that is dropped or put back by Undo comes
// to rest clear of it, and a workbench without a jar is laid out as before.
import { beforeEach, describe, expect, it } from "vitest";
import { clampPt, tidyLayout, type Bounds, type Rect } from "../lib/geometry.ts";
import { addTile, clearOfJar, clearUnder, placeTile, pushUndo, redo, removeTiles, setBounds, tidy, undo, useCanvas } from "./canvas.ts";

const T = 76;
const B: Bounds = { w: 400, h: 600, left: 8, right: 8, top: 8, bottom: 8 };
/** A 56 px jar 12 px from the top right corner, padded by 6 px as Workbench.tsx measures it. */
const JAR: Rect = { x: 400 - 12 - 56 - 6, y: 80 - 6, w: 56 + 12, h: 56 + 12 };
const TOOLS: Rect = { x: 330, y: 430, w: 56, h: 160 };

const touches = (p: { x: number; y: number }, r: Rect) => p.x + T / 2 > r.x && p.x - T / 2 < r.x + r.w && p.y + T / 2 > r.y && p.y - T / 2 < r.y + r.h;
const at = (uid: string) => {
  const t = useCanvas.getState().tiles.find((x) => x.uid === uid)!;
  return { x: t.x, y: t.y };
};

beforeEach(() => {
  useCanvas.setState({ tiles: [], size: null, bounds: null, obstacles: [], around: [], T: 76, selection: [], multi: false, focusUid: null, undo: [], redo: [] });
});

describe("the jar's box on the workbench", () => {
  it("is kept beside the obstacles, and a workbench without a jar has none", () => {
    setBounds(B, T, [TOOLS]);
    expect(useCanvas.getState()).toMatchObject({ obstacles: [TOOLS], around: [] });
    setBounds(B, T, [TOOLS, JAR], false, [JAR]);
    expect(useCanvas.getState()).toMatchObject({ obstacles: [TOOLS, JAR], around: [JAR] });
    // While the keyboard is up the layout is kept, and the boxes still follow.
    setBounds({ ...B, h: 300 }, T, [TOOLS], true);
    expect(useCanvas.getState()).toMatchObject({ obstacles: [TOOLS], around: [] });
    // The jar leaves (switched off, or the lab went back under 25).
    setBounds(B, T, [TOOLS, JAR], false, [JAR]);
    setBounds(B, T, [TOOLS]);
    expect(useCanvas.getState().around).toEqual([]);
  });

  it("moves a tile resting where the jar appears out from under it, and no other", () => {
    setBounds(B, T, [TOOLS]);
    const under = addTile({ elementId: "1", x: 340, y: 110 });
    const clear = addTile({ elementId: "2", x: 120, y: 300 });
    const leaving = addTile({ elementId: "3", x: 340, y: 110, leaving: { x: 340, y: 110 } });
    const undo = useCanvas.getState().undo;
    clearUnder(JAR);
    expect(touches(at(under), JAR)).toBe(false);
    expect(at(under)).toEqual(clampPt(at(under), B, T));
    expect(at(under).y).toBe(110); // the smallest step that stays on the workbench: to the left
    expect(at(clear)).toEqual({ x: 120, y: 300 });
    expect(at(leaving)).toEqual({ x: 340, y: 110 });
    expect(useCanvas.getState().undo).toBe(undo); // not an undo step
  });

  it("changes nothing when no tile is under the box, or before the workbench is measured", () => {
    const uid = addTile({ elementId: "1", x: 340, y: 110 });
    const before = useCanvas.getState().tiles;
    clearUnder(JAR); // no bounds yet
    expect(useCanvas.getState().tiles).toBe(before);
    setBounds(B, T, []);
    useCanvas.setState({ tiles: [{ ...before[0]!, x: 100, y: 400 }] });
    const settled = useCanvas.getState().tiles;
    clearUnder(JAR);
    expect(useCanvas.getState().tiles).toBe(settled);
    expect(at(uid)).toEqual({ x: 100, y: 400 });
  });

  it("Tidy lays its rows around the jar: no tile under it, none pushed onto a neighbour", () => {
    setBounds(B, T, [JAR], false, [JAR]);
    const uids = Array.from({ length: 9 }, (_, i) => addTile({ elementId: String(i), x: 200, y: 300 }));
    tidy();
    const pts = uids.map(at);
    for (const p of pts) expect(touches(p, JAR)).toBe(false);
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 1; j < pts.length; j++) expect(Math.abs(pts[i]!.x - pts[j]!.x) >= T || Math.abs(pts[i]!.y - pts[j]!.y) >= T).toBe(true);
    }
    expect(pts).toEqual(tidyLayout(9, B, T, [JAR]));
  });

  it("Tidy without a jar is the layout it always was", () => {
    setBounds(B, T, []);
    const uids = Array.from({ length: 9 }, (_, i) => addTile({ elementId: String(i), x: 200, y: 300 }));
    tidy();
    expect(uids.map(at)).toEqual(tidyLayout(9, B, T));
  });
});

describe("a point let go under the jar", () => {
  /** Under the jar's box: on its caption, a little left of its middle. */
  const UNDER = { x: 340, y: 110 };

  it("comes to rest beside it: the smallest step that clears the box and stays on the workbench", () => {
    setBounds(B, T, [TOOLS, JAR], false, [JAR]);
    const p = clearOfJar(UNDER);
    expect(touches(p, JAR)).toBe(false);
    expect(p).toEqual(clampPt(p, B, T));
    expect(p).toEqual({ x: JAR.x - T / 2 - 2, y: UNDER.y }); // to the left: there is no room above
    // A point that only grazes the box is under it too: a tile is as wide as T.
    expect(touches(clearOfJar({ x: JAR.x - T / 2 + 4, y: 110 }), JAR)).toBe(false);
  });

  it("stays where it is when it is clear of the jar", () => {
    setBounds(B, T, [TOOLS, JAR], false, [JAR]);
    for (const p of [{ x: 120, y: 300 }, { x: 200, y: 110 }, { x: 340, y: 300 }]) expect(clearOfJar(p)).toEqual(p);
  });

  it("is moved for the jar only: the toolbar is no reason, as before the jar", () => {
    setBounds(B, T, [TOOLS, JAR], false, [JAR]);
    const onTools = { x: 350, y: 500 };
    expect(clearOfJar(onTools)).toEqual(onTools);
  });

  it("stays where it is on a workbench without a jar, and before the workbench is measured", () => {
    expect(clearOfJar(UNDER)).toEqual(UNDER); // no bounds yet
    setBounds(B, T, [TOOLS]);
    expect(clearOfJar(UNDER)).toEqual(UNDER);
    expect(clearOfJar({ x: 350, y: 500 })).toEqual({ x: 350, y: 500 });
  });
});

describe("Undo and Redo with the jar on the workbench", () => {
  it("Undo puts a tile back clear of a jar that appeared after the snapshot was taken", () => {
    // Before the jar: a tile rests where the jar will be, and is then moved away (an undo step).
    setBounds(B, T, [TOOLS]);
    const uid = addTile({ elementId: "1", x: 340, y: 110 });
    const other = addTile({ elementId: "2", x: 120, y: 300 });
    pushUndo();
    placeTile(uid, { x: 200, y: 400 });
    // The library's 25th element: the jar appears.
    setBounds(B, T, [TOOLS, JAR], false, [JAR]);
    expect(undo()).toBe(true);
    expect(touches(at(uid), JAR)).toBe(false);
    expect(at(uid)).toEqual({ x: JAR.x - T / 2 - 2, y: 110 });
    expect(at(other)).toEqual({ x: 120, y: 300 });
  });

  it("Undo brings a removed tile back clear of the jar too", () => {
    setBounds(B, T, [TOOLS]);
    const uid = addTile({ elementId: "1", x: 340, y: 110 });
    pushUndo();
    removeTiles([uid]);
    setBounds(B, T, [TOOLS, JAR], false, [JAR]);
    expect(undo()).toBe(true);
    const back = useCanvas.getState().tiles.find((t) => t.uid === uid)!;
    expect(back).toMatchObject({ elementId: "1", fx: "restore" });
    expect(touches(back, JAR)).toBe(false);
  });

  it("Redo does the same", () => {
    setBounds(B, T, [TOOLS]);
    const uid = addTile({ elementId: "1", x: 200, y: 400 });
    pushUndo();
    placeTile(uid, { x: 340, y: 110 }); // moved to where the jar will be
    expect(undo()).toBe(true);
    expect(at(uid)).toEqual({ x: 200, y: 400 });
    setBounds(B, T, [TOOLS, JAR], false, [JAR]);
    expect(redo()).toBe(true);
    expect(touches(at(uid), JAR)).toBe(false);
  });

  it("puts every tile back exactly where it was on a workbench without a jar", () => {
    setBounds(B, T, [TOOLS]);
    const uid = addTile({ elementId: "1", x: 340, y: 110 });
    const onTools = addTile({ elementId: "2", x: 350, y: 500 });
    pushUndo();
    placeTile(uid, { x: 200, y: 400 });
    useCanvas.setState((s) => ({ tiles: s.tiles.map((t) => (t.uid === onTools ? { ...t, x: 100, y: 100 } : t)) }));
    expect(undo()).toBe(true);
    expect(at(uid)).toEqual({ x: 340, y: 110 });
    expect(at(onTools)).toEqual({ x: 350, y: 500 });
  });
});
