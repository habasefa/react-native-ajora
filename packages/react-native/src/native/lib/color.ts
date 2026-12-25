/** `[r, g, b]` of a hex color, or `undefined` for any other notation. */
function parseHex(color: string): [number, number, number] | undefined {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})([0-9a-f]{2})?$/i.exec(color)?.[1];
  if (!hex) return undefined;
  const full = hex.length === 3 ? hex.replace(/./g, "$&$&") : hex;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as [
    number,
    number,
    number,
  ];
}

/** WCAG relative luminance: 0 is black, 1 is white. */
function luminance([r, g, b]: [number, number, number]): number {
  const [lr, lg, lb] = [r, g, b].map((value) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
}

/** WCAG contrast ratio, from 1 to 21. Unknown notations count as 21. */
export function contrastRatio(a: string, b: string): number {
  const [x, y] = [parseHex(a), parseHex(b)];
  if (!x || !y) return 21;
  const [lx, ly] = [luminance(x), luminance(y)];
  return (Math.max(lx, ly) + 0.05) / (Math.min(lx, ly) + 0.05);
}

/** White unless the color is too light for white icons and labels. */
export function readableOn(background: string): string {
  return contrastRatio("#FFFFFF", background) >= 3 ? "#FFFFFF" : "#141413";
}

/** Whether a background needs light text. Unknown notations count as light. */
export function isDark(background: string): boolean {
  const rgb = parseHex(background);
  return !!rgb && luminance(rgb) < 0.18;
}

/** The color at the given opacity. Only hex colors can be changed. */
export function withAlpha(color: string, alpha: number): string {
  const rgb = parseHex(color);
  return rgb ? `rgba(${rgb.join(", ")}, ${alpha})` : color;
}
