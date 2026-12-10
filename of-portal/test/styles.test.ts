import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "src", "styles.css"), "utf8");
const DARK_QUERY = "@media (prefers-color-scheme: dark)";

function block(source: string, opening: string): string {
  const start = source.indexOf(opening);
  if (start < 0) throw new Error(`missing ${opening}`);
  let depth = 0;
  for (let i = source.indexOf("{", start); i < source.length; i++) {
    if (source[i] === "{") depth++;
    if (source[i] === "}" && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`unclosed ${opening}`);
}

function variables(source: string): Record<string, string> {
  return Object.fromEntries([...source.matchAll(/--([\w-]+):\s*(#[0-9a-f]{3,6})\b/gi)].map((match) => [match[1]!, match[2]!]));
}

function luminance(hex: string): number {
  const digits = hex.length === 4 ? [...hex.slice(1)].map((d) => d + d).join("") : hex.slice(1);
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(digits.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

const TEXT_PAIRS = [
  ["ink", "bg"], ["ink", "surface"], ["ink", "soft"], ["ink", "code-bg"], ["ink", "notice-bg"],
  ["muted", "bg"], ["muted", "surface"], ["muted", "soft"], ["muted", "notice-bg"],
  ["accent", "bg"], ["accent", "surface"], ["accent", "soft"], ["accent", "notice-bg"],
  ["accent-dark", "bg"], ["accent-dark", "soft"],
  ["on-accent", "accent"], ["on-accent", "accent-dark"], ["on-accent", "danger"],
  ["danger", "bg"], ["danger", "surface"], ["ok", "bg"], ["warn", "bg"],
  ["notice-error-ink", "notice-error-bg"], ["notice-success-ink", "notice-success-bg"],
] as const;

const CONTROL_BORDER_PAIRS = [
  ["focus", "bg"], ["focus", "surface"], ["focus", "soft"], ["muted", "surface"], ["muted", "bg"], ["accent", "bg"], ["danger", "bg"], ["danger", "surface"],
] as const;

const light = variables(block(css, ":root {"));
const dark = { ...light, ...variables(block(block(css, DARK_QUERY).slice(DARK_QUERY.length), ":root {")) };

describe("stylesheet colour schemes", () => {
  it("follows the system preference with a dark block that redefines every colour", () => {
    const darkBlock = block(css, DARK_QUERY);
    expect(darkBlock).toContain("color-scheme: dark");
    expect(Object.keys(variables(darkBlock)).sort()).toEqual(Object.keys(light).sort());
  });

  it("uses only the variables for colours outside their definitions", () => {
    const rules = css.replace(block(css, DARK_QUERY), "").replace(block(css, ":root {"), "");
    expect(rules).not.toMatch(/#[0-9a-f]{3,6}\b|\b(white|black)\b(?![-\w])|rgba?\(|hsla?\(/i);
  });

  it.each([
    ["light", light],
    ["dark", dark],
  ] as const)("meets WCAG AA contrast in the %s scheme", (_scheme, palette) => {
    const failures = [
      ...TEXT_PAIRS.map(([fg, bg]) => ({ fg, bg, ratio: contrast(palette[fg]!, palette[bg]!), min: 4.5 })),
      ...CONTROL_BORDER_PAIRS.map(([fg, bg]) => ({ fg, bg, ratio: contrast(palette[fg]!, palette[bg]!), min: 3 })),
    ].filter((pair) => !(pair.ratio >= pair.min));
    expect(failures).toEqual([]);
  });
});
