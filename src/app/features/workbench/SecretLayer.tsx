// A lab secret on screen (lib/secrets.ts, styles/secrets.css). It marks the canvas with the
// effect's name, which the style sheet turns into a dance of the tiles' drawings inside their
// boxes (their real places, their springs and their hit areas never change), and draws a tint and
// a few emoji. Nothing here takes a press.
import { useEffect, useLayoutEffect, useMemo, useRef, type CSSProperties } from "react";
import type { SecretEffect } from "../../lib/secrets.ts";
import { useSecret } from "../../state/secret.ts";

const BITS: Partial<Record<SecretEffect, number>> = { rain: 26, cross: 1, night: 16 };

export function SecretLayer() {
  const now = useSecret((s) => s.now);
  const ref = useRef<HTMLDivElement>(null);
  const run = now?.run;
  const effect = now?.effect;

  // Each tile gets its way to the middle and a number of its own, once, as the effect starts.
  useLayoutEffect(() => {
    const canvas = ref.current?.parentElement;
    if (!canvas || !effect) return;
    const c = canvas.getBoundingClientRect();
    const tiles = [...canvas.querySelectorAll<HTMLElement>(".ct")];
    const boxes = tiles.map((el) => el.getBoundingClientRect());
    tiles.forEach((el, i) => {
      const r = boxes[i]!;
      el.style.setProperty("--sx", `${Math.round(c.left + c.width / 2 - r.left - r.width / 2)}px`);
      el.style.setProperty("--sy", `${Math.round(c.top + c.height / 2 - r.top - r.height / 2)}px`);
      el.style.setProperty("--sr", (((i * 0.618) % 1) * 2 - 1).toFixed(2));
    });
    ref.current?.style.setProperty("--w", `${Math.round(c.width)}px`);
    ref.current?.style.setProperty("--h", `${Math.round(c.height)}px`);
    canvas.dataset.secret = effect;
    return () => {
      delete canvas.dataset.secret;
      for (const el of tiles) for (const p of ["--sx", "--sy", "--sr"]) el.style.removeProperty(p);
    };
  }, [effect, run]);

  useEffect(() => () => useSecret.setState({ now: null }), []);

  const bits = useMemo(
    () =>
      Array.from({ length: (effect && BITS[effect]) ?? 0 }, () => ({
        "--x": `${(Math.random() * 96).toFixed(1)}%`,
        "--y": `${(Math.random() * 80 + 5).toFixed(1)}%`,
        "--d": `${(Math.random() * 1.8).toFixed(2)}s`,
        "--size": `${Math.round(20 + Math.random() * 18)}px`,
        "--spin": `${Math.round((Math.random() - 0.5) * 300)}deg`,
      })) as CSSProperties[],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [effect, run],
  );

  return (
    <div ref={ref} className="secret-layer" aria-hidden="true" data-testid="secret-layer" data-effect={effect}>
      {now && <span key={`w${now.run}`} className="secret-wash" />}
      {now &&
        bits.map((style, i) => (
          <i key={`${now.run}-${i}`} style={style}>
            {now.effect === "night" ? "✦" : now.emoji}
          </i>
        ))}
    </div>
  );
}
