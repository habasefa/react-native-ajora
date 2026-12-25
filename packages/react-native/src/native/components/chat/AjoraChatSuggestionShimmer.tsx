import * as React from "react";
import { Animated, View, StyleSheet, StyleProp, ViewStyle } from "react-native";
import { useReducedMotion } from "react-native-reanimated";
import { useAjoraTheme } from "../../providers/AjoraThemeProvider";

// Pill dimensions deliberately mirror AjoraChatSuggestionPill so the shimmer
// placeholder occupies the same layout slot — swapping to a real pill when
// the suggestion arrives doesn't jump.
const PILL_HEIGHT = 40;
const PILL_RADIUS = 20;
const PULSE_MS = 700;

export interface AjoraChatSuggestionShimmerProps {
  /** Width of the shimmer placeholder. Varying widths across placeholders
   *  reads more naturally than a uniform row. */
  width?: number;
  /** Override the base + highlight colors. Defaults derive from theme. */
  colors?: readonly [string, string];
  style?: StyleProp<ViewStyle>;
}

export const AjoraChatSuggestionShimmer = React.forwardRef<
  View,
  AjoraChatSuggestionShimmerProps
>(({ width = 104, colors, style }, ref) => {
  const theme = useAjoraTheme();
  const isReducedMotion = useReducedMotion();
  const pulse = React.useRef(new Animated.Value(0)).current;
  const [base, highlight] = colors ?? [
    theme.colors.surface,
    theme.colors.border,
  ];

  React.useEffect(() => {
    if (isReducedMotion) return undefined;
    const fadeTo = (toValue: number) =>
      Animated.timing(pulse, {
        toValue,
        duration: PULSE_MS,
        useNativeDriver: true,
      });
    const loop = Animated.loop(Animated.sequence([fadeTo(1), fadeTo(0)]));
    loop.start();
    return () => loop.stop();
  }, [isReducedMotion, pulse]);

  return (
    <View
      ref={ref}
      style={[styles.pill, { width, backgroundColor: base }, style]}
    >
      <Animated.View
        style={[
          StyleSheet.absoluteFill,
          { backgroundColor: highlight, opacity: pulse },
        ]}
      />
    </View>
  );
});

AjoraChatSuggestionShimmer.displayName = "AjoraChatSuggestionShimmer";

const styles = StyleSheet.create({
  // Match the margins of AjoraChatSuggestionPill so shimmers sit on the
  // same horizontal rhythm as real pills.
  pill: {
    height: PILL_HEIGHT,
    borderRadius: PILL_RADIUS,
    overflow: "hidden",
    marginRight: 8,
    marginBottom: 8,
  },
});

export default AjoraChatSuggestionShimmer;
