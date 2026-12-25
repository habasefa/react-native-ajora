import * as React from "react";
import { useEffect, useRef } from "react";
import {
  View,
  Text as RnText,
  StyleSheet,
  StyleProp,
  ViewStyle,
  TextStyle,
  Animated,
  Easing,
} from "react-native";
import { renderSlot, WithSlots } from "../../lib/slots";
import {
  useAjoraChatConfiguration,
  AjoraChatDefaultLabels,
} from "../../providers/AjoraChatConfigurationProvider";
import { useReducedMotion } from "react-native-reanimated";
import { useAjoraTheme } from "../../providers/AjoraThemeProvider";

// ============================================================================
// Types
// ============================================================================

/**
 * Theme configuration for the loading state
 */
export interface AjoraChatLoadingStateTheme {
  /** Background color */
  backgroundColor?: string;
  /** Spinner/dot color */
  spinnerColor?: string;
  /** Text color */
  textColor?: string;
  /** Dot size */
  dotSize?: number;
}

// ============================================================================
// Loading State Types
// ============================================================================

export type AjoraChatLoadingStateType =
  | "connecting"
  | "loading"
  | "thinking"
  | "reconnecting";

// ============================================================================
// Sub-component Types
// ============================================================================

export interface AjoraChatLoadingStateDotsProps {
  color?: string;
  size?: number;
  style?: StyleProp<ViewStyle>;
}

export interface AjoraChatLoadingStateTextProps {
  children?: React.ReactNode;
  style?: StyleProp<TextStyle>;
}

// ============================================================================
// Slot Types
// ============================================================================

type LoadingStateSlots = {
  dots: typeof AjoraChatLoadingState.Dots;
  /** A string replaces the loading text itself. */
  text: typeof AjoraChatLoadingState.Text;
};

type LoadingStateRestProps = {
  /** Type of loading state */
  type?: AjoraChatLoadingStateType;
  /** Whether to show the loading text */
  showText?: boolean;
  /** Theme configuration */
  theme?: AjoraChatLoadingStateTheme;
  /** Container style */
  style?: StyleProp<ViewStyle>;
  /**
   * `skeleton` draws the outline of a conversation instead of the dots, which
   * suits a history that is about to appear.
   */
  layout?: "horizontal" | "vertical" | "skeleton";
};

export type AjoraChatLoadingStateProps = WithSlots<
  LoadingStateSlots,
  LoadingStateRestProps
>;

// ============================================================================
// Animated Dots Component
// ============================================================================

function AnimatedDots({
  color,
  size = 8,
  style,
}: AjoraChatLoadingStateDotsProps) {
  const dot1Anim = useRef(new Animated.Value(0)).current;
  const dot2Anim = useRef(new Animated.Value(0)).current;
  const dot3Anim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const createDotAnimation = (animValue: Animated.Value, delay: number) => {
      return Animated.loop(
        Animated.sequence([
          Animated.delay(delay),
          Animated.timing(animValue, {
            toValue: 1,
            duration: 300,
            easing: Easing.ease,
            useNativeDriver: true,
          }),
          Animated.timing(animValue, {
            toValue: 0,
            duration: 300,
            easing: Easing.ease,
            useNativeDriver: true,
          }),
        ]),
      );
    };

    const animations = [
      createDotAnimation(dot1Anim, 0),
      createDotAnimation(dot2Anim, 150),
      createDotAnimation(dot3Anim, 300),
    ];

    animations.forEach((anim) => anim.start());

    return () => {
      animations.forEach((anim) => anim.stop());
    };
  }, [dot1Anim, dot2Anim, dot3Anim]);

  const dotStyle = {
    width: size,
    height: size,
    borderRadius: size / 2,
    backgroundColor: color,
    marginHorizontal: size / 4,
  };

  return (
    <View style={[styles.dotsContainer, style]}>
      <Animated.View
        style={[
          dotStyle,
          {
            opacity: dot1Anim.interpolate({
              inputRange: [0, 1],
              outputRange: [0.3, 1],
            }),
            transform: [
              {
                scale: dot1Anim.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0.8, 1.2],
                }),
              },
            ],
          },
        ]}
      />
      <Animated.View
        style={[
          dotStyle,
          {
            opacity: dot2Anim.interpolate({
              inputRange: [0, 1],
              outputRange: [0.3, 1],
            }),
            transform: [
              {
                scale: dot2Anim.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0.8, 1.2],
                }),
              },
            ],
          },
        ]}
      />
      <Animated.View
        style={[
          dotStyle,
          {
            opacity: dot3Anim.interpolate({
              inputRange: [0, 1],
              outputRange: [0.3, 1],
            }),
            transform: [
              {
                scale: dot3Anim.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0.8, 1.2],
                }),
              },
            ],
          },
        ]}
      />
    </View>
  );
}

/** Outline of a short conversation. */
function Skeleton({ color }: { color: string }) {
  const isReducedMotion = useReducedMotion();
  const pulse = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    if (isReducedMotion) return undefined;
    const animation = Animated.loop(
      Animated.sequence(
        [0.45, 1].map((toValue) =>
          Animated.timing(pulse, {
            toValue,
            duration: 800,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
        ),
      ),
    );
    animation.start();
    return () => animation.stop();
  }, [isReducedMotion, pulse]);

  const line = (width: ViewStyle["width"]) => (
    <View style={[styles.skeletonLine, { width, backgroundColor: color }]} />
  );
  return (
    <Animated.View style={[styles.skeleton, { opacity: pulse }]}>
      {[0, 1].map((index) => (
        <View key={index} style={styles.skeletonTurn}>
          <View
            style={[
              styles.skeletonBubble,
              { width: index ? "38%" : "56%", backgroundColor: color },
            ]}
          />
          {line("94%")}
          {line("100%")}
          {line(index ? "46%" : "72%")}
        </View>
      ))}
    </Animated.View>
  );
}

// ============================================================================
// Main Component
// ============================================================================

export function AjoraChatLoadingState({
  type = "connecting",
  showText = true,
  theme: customTheme,
  style,
  layout = "vertical",
  dots,
  text: textSlot,
  children,
  ...rest
}: AjoraChatLoadingStateProps) {
  const configuration = useAjoraChatConfiguration();
  const globalTheme = useAjoraTheme();

  const theme: AjoraChatLoadingStateTheme = React.useMemo(
    () => ({
      backgroundColor: customTheme?.backgroundColor ?? "transparent",
      spinnerColor: customTheme?.spinnerColor ?? globalTheme.colors.primary,
      textColor: customTheme?.textColor ?? globalTheme.colors.textSecondary,
      dotSize: customTheme?.dotSize ?? 8,
    }),
    [customTheme, globalTheme],
  );

  // Resolve loading text based on type
  const getDefaultText = (): string => {
    switch (type) {
      case "connecting":
        return (
          configuration?.labels.chatLoadingConnecting ??
          AjoraChatDefaultLabels.chatLoadingConnecting ??
          "Connecting..."
        );
      case "loading":
        return (
          configuration?.labels.chatLoadingMessages ??
          AjoraChatDefaultLabels.chatLoadingMessages ??
          "Loading messages..."
        );
      case "thinking":
        return (
          configuration?.labels.chatLoadingThinking ??
          AjoraChatDefaultLabels.chatLoadingThinking ??
          "Thinking..."
        );
      case "reconnecting":
        return (
          configuration?.labels.chatLoadingReconnecting ??
          AjoraChatDefaultLabels.chatLoadingReconnecting ??
          "Reconnecting..."
        );
      default:
        return "Loading...";
    }
  };

  const isCustomText = typeof textSlot === "string";
  const resolvedText = isCustomText ? textSlot : getDefaultText();

  // Render slots
  const BoundDots = renderSlot(dots, AjoraChatLoadingState.Dots, {
    color: theme.spinnerColor,
    size: theme.dotSize,
  });

  const BoundText =
    showText && resolvedText
      ? renderSlot(isCustomText ? undefined : textSlot, AjoraChatLoadingState.Text, {
          children: resolvedText,
          style: { color: theme.textColor },
        })
      : null;

  // Render function children pattern
  if (children) {
    return (
      <React.Fragment>
        {children({
          dots: BoundDots,
          text: BoundText ?? <></>,
          ...rest,
        })}
      </React.Fragment>
    );
  }

  if (layout === "skeleton") {
    return (
      <View
        style={[
          styles.skeletonContainer,
          { backgroundColor: theme.backgroundColor },
          style,
        ]}
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel={resolvedText}
        {...rest}
      >
        <Skeleton color={globalTheme.colors.assistantBubble} />
      </View>
    );
  }

  const containerStyle = [
    styles.container,
    layout === "horizontal" && styles.containerHorizontal,
    { backgroundColor: theme.backgroundColor },
    style,
  ];

  return (
    <View
      style={containerStyle}
      accessibilityRole="progressbar"
      accessibilityLabel={resolvedText}
      {...rest}
    >
      {BoundDots}
      {BoundText}
    </View>
  );
}

// ============================================================================
// Namespace Sub-components
// ============================================================================

export namespace AjoraChatLoadingState {
  export const Dots: React.FC<AjoraChatLoadingStateDotsProps> = AnimatedDots;

  export const Text: React.FC<AjoraChatLoadingStateTextProps> = ({
    children,
    style,
  }) => <RnText style={[styles.text, style]}>{children}</RnText>;
}

// ============================================================================
// Styles
// ============================================================================

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 32,
    paddingHorizontal: 16,
  },
  containerHorizontal: {
    flexDirection: "row",
    paddingVertical: 16,
  },
  dotsContainer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 12,
  },
  skeletonContainer: {
    flex: 1,
    alignSelf: "stretch",
    paddingHorizontal: 20,
    paddingTop: 16,
  },
  skeleton: {
    gap: 32,
  },
  skeletonTurn: {
    gap: 12,
  },
  skeletonBubble: {
    alignSelf: "flex-end",
    height: 44,
    marginBottom: 12,
    borderRadius: 16,
  },
  skeletonLine: {
    height: 14,
    borderRadius: 7,
  },
  text: {
    fontSize: 14,
    textAlign: "center",
  },
});

export default AjoraChatLoadingState;
