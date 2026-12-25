import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({
  Platform: { OS: "ios", select: (options: any) => options.ios },
}));

import { contrastRatio, isDark, readableOn } from "../color";
import { darkTheme, lightTheme } from "../../providers/AjoraThemeProvider";
import { themePresets } from "../../themes";

describe("colors", () => {
  it("picks readable text for a background", () => {
    expect(readableOn("#FFEB3B")).toBe("#141413");
    expect(readableOn("#1E3A8A")).toBe("#FFFFFF");
  });

  it("tells dark backgrounds from light ones", () => {
    expect(isDark(darkTheme.colors.inputBackground)).toBe(true);
    expect(isDark(lightTheme.colors.inputBackground)).toBe(false);
  });

  it.each(Object.entries(themePresets))(
    "keeps text of the %s preset readable",
    (_name, { colors }) => {
      const pairs = [
        [colors.text, colors.background],
        [colors.userBubbleText, colors.userBubble],
        [colors.error, colors.errorBackground],
      ];
      for (const [text, background] of pairs) {
        expect(contrastRatio(text!, background!)).toBeGreaterThanOrEqual(4.5);
      }
    },
  );
});
