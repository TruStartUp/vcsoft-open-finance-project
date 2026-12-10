import { describe, expect, it } from "vitest";
import { HTML_SECURITY_HEADERS, page } from "../src/oauth/html.js";

const style = /<style>([\s\S]*)<\/style>/.exec(page("t", ""))![1]!;
const DARK_QUERY = "@media (prefers-color-scheme:dark)";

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
  ["ink", "bg"], ["ink", "surface"], ["ink", "notice-bg"], ["muted", "bg"], ["muted", "surface"],
  ["accent", "bg"], ["accent", "surface"], ["on-accent", "accent"],
  ["danger", "bg"], ["danger", "surface"], ["danger", "error-bg"], ["ok", "success-bg"],
] as const;

const CONTROL_BORDER_PAIRS = [["focus", "bg"], ["focus", "surface"], ["muted", "surface"], ["muted", "bg"], ["accent", "bg"], ["danger", "surface"]] as const;

const light = variables(block(style, ":root{"));
const dark = { ...light, ...variables(block(block(style, DARK_QUERY).slice(DARK_QUERY.length), ":root{")) };

describe("consumer screens colour schemes", () => {
  it("follow the system preference with a dark block that redefines every colour, inside the existing style element", () => {
    const darkBlock = block(style, DARK_QUERY);
    expect(darkBlock).toContain("color-scheme:dark");
    expect(Object.keys(variables(darkBlock)).sort()).toEqual(Object.keys(light).sort());
    expect(HTML_SECURITY_HEADERS["Content-Security-Policy"]).toBe("default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
  });

  it("use only the variables for colours outside their definitions", () => {
    const rules = style.replace(block(style, DARK_QUERY), "").replace(block(style, ":root{"), "");
    expect(rules).not.toMatch(/#[0-9a-f]{3,6}\b|\b(white|black)\b(?![-\w])|rgba?\(|hsla?\(/i);
  });

  it.each([
    ["light", light],
    ["dark", dark],
  ] as const)("meet WCAG AA contrast in the %s scheme", (_scheme, palette) => {
    const failures = [
      ...TEXT_PAIRS.map(([fg, bg]) => ({ fg, bg, ratio: contrast(palette[fg]!, palette[bg]!), min: 4.5 })),
      ...CONTROL_BORDER_PAIRS.map(([fg, bg]) => ({ fg, bg, ratio: contrast(palette[fg]!, palette[bg]!), min: 3 })),
    ].filter((pair) => !(pair.ratio >= pair.min));
    expect(failures).toEqual([]);
  });
});
