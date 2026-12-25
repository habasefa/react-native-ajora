import { describe, expect, it } from "vitest";
import { Tiktoken } from "js-tiktoken/lite";
import o200k from "js-tiktoken/ranks/o200k_base";
import { countTokens } from "./token-count";

describe("countTokens", () => {
  const reference = new Tiktoken(o200k);
  const expected = (text: string) => reference.encode(text, [], []).length;

  it.each([
    ["empty", ""],
    [
      "English",
      "Photosynthesis doesn't happen at night; that's when it stops.",
    ],
    ["Amharic", "ፎቶሲንተሲስ በብርሃን ኃይል የሚካሄድ ሂደት ነው። ይህን ማወቅ ጠቃሚ ነው፡፡"],
    ["Oromo", "Barattoonni qormaata biyyaalessaa kutaa 12ffaa ni qophaa'u."],
    ["LaTeX", "$$\\int_0^{\\infty} e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}$$"],
    [
      "JSON",
      JSON.stringify({ a: [1, 2.5, null], b: 'x\n"y"\\z', c: { d: "" } }),
    ],
    ["numbers", "1234567890 3.14159 1,000,000 2017 A.D."],
    ["spaces", "  a\t\tb \r\n\r\n   c      \n "],
    ["emoji", "👩🏽‍🔬 ✅ 🇪🇹 e\u0301"],
    ["a broken emoji", "half \ud83d end"],
    ["one long word", "pneumono".repeat(60)],
    ["repeated characters", "=".repeat(700) + " ".repeat(700)],
  ])("matches js-tiktoken on %s", (_name, text) => {
    expect(countTokens(text)).toBe(expected(text));
  });

  it("matches js-tiktoken on random mixed text", () => {
    // A fixed seed, so a failure can be repeated.
    let seed = 20261225;
    const next = (n: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      return (seed >>> 8) % n;
    };
    const ranges = [
      [32, 95],
      [32, 95],
      [97, 26],
      [0x1200, 0x180],
      [0xa0, 0x500],
      [9, 5],
      [0x1f600, 80],
    ];
    for (let i = 0; i < 1_500; i++) {
      let text = "";
      for (let run = next(12); run >= 0; run--) {
        const [from, span] = ranges[next(ranges.length)];
        for (let n = next(14); n >= 0; n--) {
          text += String.fromCodePoint(from + next(span));
        }
      }
      expect([text, countTokens(text)]).toEqual([text, expected(text)]);
    }
  });

  it("counts control markers as text instead of failing", () => {
    expect(countTokens("What does <|endoftext|> mean?")).toBe(
      expected("What does <|endoftext|> mean?"),
    );
  });
});
