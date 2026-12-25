import React, { useEffect } from "react";
import { View, Text, StyleSheet, StyleProp, ViewStyle } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  type SharedValue,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import {
  AjoraChatDefaultLabels,
  useAjoraChatConfiguration,
} from "../../providers/AjoraChatConfigurationProvider";
import { useAjoraTheme } from "../../providers/AjoraThemeProvider";

// ============================================================================
// Types
// ============================================================================

export interface AjoraChatThinkingIndicatorProps {
  /** Whether the assistant is currently thinking/running */
  isThinking?: boolean;
  /** Optional title from THINKING_START (e.g., "Planning"). Shown
   *  above the streamed text. */
  title?: string;
  /** Optional live thinking text. Only the last non-empty line is shown,
   *  truncated to a single line so the indicator stays compact. */
  text?: string;
  /** Custom dot color */
  dotColor?: string;
  /** Size of each dot */
  dotSize?: number;
  /** Gap between dots */
  gap?: number;
  /** Container style override */
  style?: StyleProp<ViewStyle>;
  /** Custom colors override */
  colors?: {
    background?: string;
    dotDefault?: string;
    title?: string;
    text?: string;
  };
}

// ============================================================================
// Loading Dots Animation Component
// ============================================================================

interface LoadingDotsProps {
  dotColor?: string;
  dotSize?: number;
  gap?: number;
  style?: StyleProp<ViewStyle>;
}

const CYCLE_MS = 1200;
const STEADY = 1;

function Dot({
  clock,
  index,
  color,
  size,
}: {
  clock: SharedValue<number>;
  index: number;
  color?: string;
  size: number;
}) {
  const animatedStyle = useAnimatedStyle(() => {
    // Each dot brightens a sixth of the cycle after the one before it.
    const phase = (clock.value - index / 6 + 1) % 1;
    const strength =
      clock.value === STEADY ? 1 : Math.max(0, Math.sin(phase * 2 * Math.PI));
    return { opacity: 0.3 + 0.7 * strength };
  });
  return (
    <Animated.View
      style={[
        { width: size, height: size, borderRadius: size / 2 },
        { backgroundColor: color },
        animatedStyle,
      ]}
    />
  );
}

const LoadingDots: React.FC<LoadingDotsProps> = ({
  dotColor,
  dotSize = 6,
  gap = 6,
  style,
}) => {
  const isReducedMotion = useReducedMotion();
  const clock = useSharedValue(0);

  useEffect(() => {
    if (isReducedMotion) {
      clock.value = STEADY;
      return undefined;
    }
    clock.value = 0;
    clock.value = withRepeat(
      withTiming(0.999, { duration: CYCLE_MS, easing: Easing.linear }),
      -1,
    );
    return () => cancelAnimation(clock);
  }, [clock, isReducedMotion]);

  return (
    <View style={[styles.dots, { gap }, style]}>
      {[0, 1, 2].map((index) => (
        <Dot
          key={index}
          clock={clock}
          index={index}
          color={dotColor}
          size={dotSize}
        />
      ))}
    </View>
  );
};

// ============================================================================
// Helpers
// ============================================================================

// Surface only the most recent non-empty line. Streaming reasoning often
// arrives as multiple short lines, and showing the whole buffer would make
// the indicator jump. The last line is what's actively being written.
function lastLine(text: string | undefined): string {
  if (!text) return "";
  const trimmed = text.replace(/\s+$/g, "");
  if (!trimmed) return "";
  const idx = trimmed.lastIndexOf("\n");
  return idx === -1 ? trimmed : trimmed.slice(idx + 1);
}

// ============================================================================
// Main Component
// ============================================================================

export function AjoraChatThinkingIndicator({
  isThinking = false,
  title,
  text,
  dotColor,
  dotSize = 6,
  gap = 5,
  style,
  colors: colorOverrides,
}: AjoraChatThinkingIndicatorProps) {
  const theme = useAjoraTheme();
  const labels = useAjoraChatConfiguration()?.labels ?? AjoraChatDefaultLabels;
  if (!isThinking) return null;

  const colors = {
    background: colorOverrides?.background ?? "transparent",
    dotDefault: colorOverrides?.dotDefault ?? theme.colors.primary,
    title: colorOverrides?.title ?? theme.colors.text,
    text: colorOverrides?.text ?? theme.colors.textSecondary,
  };
  const liveText = lastLine(text);

  // It leaves at once: the answer that replaces it starts in the same place.
  return (
    <View
      style={[styles.container, { backgroundColor: colors.background }, style]}
      accessible
      accessibilityLabel={title || labels.chatLoadingThinking}
    >
      <LoadingDots
        dotColor={dotColor ?? colors.dotDefault}
        dotSize={dotSize}
        gap={gap}
      />
      {title || liveText ? (
        <View style={styles.textColumn}>
          {title ? (
            <Text
              style={[styles.title, { color: colors.title }]}
              numberOfLines={1}
              ellipsizeMode="tail"
            >
              {title}
            </Text>
          ) : null}
          {liveText ? (
            <Text
              style={[styles.text, { color: colors.text }]}
              numberOfLines={1}
              ellipsizeMode="tail"
            >
              {liveText}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

// ============================================================================
// Styles
// ============================================================================

const styles = StyleSheet.create({
  container: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 24,
    paddingHorizontal: 20,
    gap: 12,
  },
  dots: {
    flexDirection: "row",
    alignItems: "center",
  },
  textColumn: {
    flex: 1,
  },
  title: {
    fontSize: 14,
    lineHeight: 20,
  },
  text: {
    fontSize: 14,
    lineHeight: 20,
  },
});

export default AjoraChatThinkingIndicator;
