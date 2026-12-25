import React from "react";
import { Text } from "react-native";
import {
  createMarkdownStyles,
  DEFAULT_MARKDOWN_THEME,
  type MarkdownTheme,
} from "./markdownStyle";
import { useLinkPress } from "./use-link-press";

// Optional imports — graceful fallback when peer deps are not installed.
let EnrichedMarkdownText: React.ComponentType<any> | null = null;
let StreamdownText: React.ComponentType<any> | null = null;
try {
  EnrichedMarkdownText =
    require("react-native-enriched-markdown").EnrichedMarkdownText;
} catch {
  // react-native-enriched-markdown not installed
}
try {
  StreamdownText = require("react-native-streamdown").StreamdownText;
} catch {
  // react-native-streamdown not installed — streaming falls back to static rendering
}

export interface RichTextProps {
  text: string;
  /** Semantic theme — drives all markdown colors, sizes, and borders. */
  theme?: MarkdownTheme;
  /** Changes single values of the styles made from `theme`. */
  styleOverrides?: Parameters<typeof createMarkdownStyles>[1];
  isThinking?: boolean;
  streaming?: boolean;
  /** Whether text can be selected with a long press. Defaults to the
   *  renderer's own setting. */
  selectable?: boolean;
  /**
   * Receives every pressed link. Without it, only http, https, mailto and tel
   * links are opened and all others are ignored.
   */
  onLinkPress?: (url: string) => void;
}

/**
 * Converts LaTeX delimiters to the format expected by react-native-enriched-markdown.
 * AI models commonly emit \[...\] and \(...\) but the library expects $$...$$ and $...$.
 */
function convertLatexDelimiters(text: string): string {
  if (!text) return text;

  let result = text;

  // Convert display math: \[ ... \] → $$ ... $$
  result = result.replace(/\\\[([\s\S]*?)\\\]/g, (_, content) => {
    return `$$${content}$$`;
  });

  // Convert inline math: \( ... \) → $ ... $
  result = result.replace(/\\\(([\s\S]*?)\\\)/g, (_, content) => {
    return `$${content}$`;
  });

  return result;
}

const RichText = ({
  text,
  theme: propTheme,
  styleOverrides,
  isThinking = false,
  streaming = false,
  selectable,
  onLinkPress,
}: RichTextProps) => {
  const processedText = React.useMemo(
    () => convertLatexDelimiters(text),
    [text],
  );

  // If thinking, dim the text by swapping textColor → mutedColor
  const theme = React.useMemo<MarkdownTheme>(() => {
    const base = propTheme ?? DEFAULT_MARKDOWN_THEME;
    if (!isThinking) return base;
    return { ...base, textColor: base.mutedColor };
  }, [propTheme, isThinking]);

  const markdownStyle = React.useMemo(
    () => createMarkdownStyles(theme, styleOverrides),
    [theme, styleOverrides],
  );

  const handleLinkPress = useLinkPress(onLinkPress);

  // Fallback when react-native-enriched-markdown is not installed
  if (!EnrichedMarkdownText) {
    return (
      <Text
        selectable={selectable}
        style={{
          color: theme.textColor,
          fontSize: theme.fontSize,
          lineHeight: theme.lineHeight,
          fontFamily: theme.fontFamily,
        }}
      >
        {processedText}
      </Text>
    );
  }

  // An explicit `undefined` would replace the renderer's default.
  const selection = selectable === undefined ? {} : { selectable };

  // Use StreamdownText for in-progress streaming messages when available
  if (streaming && StreamdownText) {
    return (
      <StreamdownText
        markdown={processedText}
        flavor="github"
        markdownStyle={markdownStyle}
        onLinkPress={handleLinkPress}
        {...selection}
      />
    );
  }

  return (
    <EnrichedMarkdownText
      markdown={processedText}
      flavor="github"
      markdownStyle={markdownStyle}
      onLinkPress={handleLinkPress}
      {...selection}
    />
  );
};

export default RichText;
