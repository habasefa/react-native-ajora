import * as React from "react";
import {
  View,
  Text,
  StyleSheet,
  StyleProp,
  ViewStyle,
  TextStyle,
  Pressable,
  Keyboard,
} from "react-native";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import Ionicons, {
  type IoniconsIconName,
} from "@react-native-vector-icons/ionicons/static";
import { renderSlot, WithSlots } from "../../lib/slots";
import {
  useAjoraChatConfiguration,
  AjoraChatDefaultLabels,
} from "../../providers/AjoraChatConfigurationProvider";
import { useAjoraTheme } from "../../providers/AjoraThemeProvider";
import type { IconFamily, IconName, Suggestion } from "../../../core";
import { KeyboardProgressContext } from "./chat-layout";
import { AjoraIcon } from "../../lib/icons";

/** Default icon used when no icon is specified */
const DEFAULT_SUGGESTION_ICON = "sparkles-outline";

// ============================================================================
// Types
// ============================================================================

/**
 * Color overrides for the empty state component
 */
export interface AjoraChatEmptyStateColors {
  /** Icon color */
  icon?: string;
  /** Title text color */
  title?: string;
  /** Subtitle text color */
  subtitle?: string;
  /** Suggestion card background color */
  suggestionBackground?: string;
  /** Suggestion card text color */
  suggestionText?: string;
  /** Suggestion card subtitle/description color */
  suggestionSubtitle?: string;
  /** Suggestion card border color */
  suggestionBorder?: string;
  /** Suggestion card icon color */
  suggestionIcon?: string;
  /** Suggestion card icon background color */
  suggestionIconBackground?: string;
  /** Suggestion card arrow color */
  suggestionArrow?: string;
  /** Background color */
  background?: string;
}

// ============================================================================
// Sub-component Types
// ============================================================================

export interface AjoraChatEmptyStateIconProps {
  name?: IoniconsIconName;
  size?: number;
  color?: string;
  style?: StyleProp<ViewStyle>;
}

export interface AjoraChatEmptyStateTitleProps {
  children?: React.ReactNode;
  style?: StyleProp<TextStyle>;
}

export interface AjoraChatEmptyStateSubtitleProps {
  children?: React.ReactNode;
  style?: StyleProp<TextStyle>;
}

export interface AjoraChatEmptyStateSuggestionProps {
  suggestion: Suggestion;
  onPress?: (suggestion: Suggestion) => void;
  style?: StyleProp<ViewStyle>;
  textStyle?: StyleProp<TextStyle>;
  colors?: AjoraChatEmptyStateColors;
  /** Override icon name for this suggestion */
  icon?: IconName;
  /** Override icon family for this suggestion */
  iconFamily?: IconFamily;
  /** Show subtitle/description */
  showDescription?: boolean;
}

export interface AjoraChatEmptyStateSuggestionsProps {
  suggestions?: Suggestion[];
  onSelectSuggestion?: (suggestion: Suggestion) => void;
  style?: StyleProp<ViewStyle>;
  colors?: AjoraChatEmptyStateColors;
}

// ============================================================================
// Slot Types
// ============================================================================

type EmptyStateSlots = {
  icon: typeof AjoraChatEmptyState.Icon;
  titleContent: typeof AjoraChatEmptyState.Title;
  subtitleContent: typeof AjoraChatEmptyState.Subtitle;
  suggestionsContent: typeof AjoraChatEmptyState.Suggestions;
};

type EmptyStateRestProps = {
  /** Custom icon name */
  iconName?: IoniconsIconName;
  /** Custom title text */
  title?: string;
  /** Custom subtitle text */
  subtitle?: string;
  /** Starter suggestions to show */
  suggestions?: Suggestion[];
  /** Callback when a suggestion is selected */
  onSelectSuggestion?: (suggestion: Suggestion) => void;
  /** Color overrides */
  colors?: AjoraChatEmptyStateColors;
  /** Icon size */
  iconSize?: number;
  /** Container style */
  style?: StyleProp<ViewStyle>;
};

export type AjoraChatEmptyStateProps = WithSlots<
  EmptyStateSlots,
  EmptyStateRestProps
>;

/** Leaves the room above an open keyboard to the title and the composer. */
function HiddenByKeyboard({ children }: { children: React.ReactNode }) {
  const progress = React.useContext(KeyboardProgressContext);
  const [isHidden, setIsHidden] = React.useState(false);

  React.useEffect(() => {
    if (!progress) return undefined;
    const subscriptions = [
      Keyboard.addListener("keyboardDidShow", () => setIsHidden(true)),
      Keyboard.addListener("keyboardDidHide", () => setIsHidden(false)),
    ];
    return () => subscriptions.forEach((one) => one.remove());
  }, [progress]);

  const fade = useAnimatedStyle(
    // Gone halfway, before the composer slides over them.
    () => ({ opacity: Math.max(0, 1 - 2 * (progress?.value ?? 0)) }),
    [progress],
  );
  return (
    <Animated.View
      style={[styles.suggestions, fade]}
      pointerEvents={isHidden ? "none" : "auto"}
      accessibilityElementsHidden={isHidden}
      importantForAccessibility={isHidden ? "no-hide-descendants" : "auto"}
    >
      {children}
    </Animated.View>
  );
}

// ============================================================================
// Main Component
// ============================================================================

export function AjoraChatEmptyState({
  iconName = "sparkles",
  title,
  subtitle,
  suggestions,
  onSelectSuggestion,
  colors: colorOverrides,
  iconSize = 32,
  style,
  icon,
  titleContent,
  subtitleContent,
  suggestionsContent,
  children,
  ...rest
}: AjoraChatEmptyStateProps) {
  const configuration = useAjoraChatConfiguration();
  const theme = useAjoraTheme();

  // ========================================================================
  // Theme - Priority: colorOverrides > global theme (user custom > default)
  // ========================================================================

  const colors = React.useMemo(
    () => ({
      icon: colorOverrides?.icon ?? theme.colors.primary,
      title: colorOverrides?.title ?? theme.colors.text,
      subtitle: colorOverrides?.subtitle ?? theme.colors.textSecondary,
      suggestionBackground:
        colorOverrides?.suggestionBackground ?? "transparent",
      suggestionText: colorOverrides?.suggestionText ?? theme.colors.text,
      suggestionSubtitle:
        colorOverrides?.suggestionSubtitle ?? theme.colors.textSecondary,
      suggestionBorder: colorOverrides?.suggestionBorder ?? theme.colors.border,
      suggestionIcon: colorOverrides?.suggestionIcon ?? theme.colors.iconDefault,
      suggestionIconBackground:
        colorOverrides?.suggestionIconBackground ?? "transparent",
      suggestionArrow:
        colorOverrides?.suggestionArrow ?? theme.colors.textSecondary,
      background: colorOverrides?.background ?? "transparent",
    }),
    [theme, colorOverrides],
  );

  // Resolve labels
  const resolvedTitle =
    title ??
    configuration?.labels.chatEmptyStateTitle ??
    AjoraChatDefaultLabels.chatEmptyStateTitle ??
    "How can I help you today?";

  const resolvedSubtitle =
    subtitle ??
    configuration?.labels.chatEmptyStateSubtitle ??
    AjoraChatDefaultLabels.chatEmptyStateSubtitle;

  // Render slots
  const BoundIcon = renderSlot(icon, AjoraChatEmptyState.Icon, {
    name: iconName,
    size: iconSize,
    color: colors.icon,
  });

  const BoundTitle = renderSlot(titleContent, AjoraChatEmptyState.Title, {
    children: resolvedTitle,
    style: { color: colors.title, fontFamily: theme.typography.reading },
  });

  const BoundSubtitle = resolvedSubtitle
    ? renderSlot(subtitleContent, AjoraChatEmptyState.Subtitle, {
        children: resolvedSubtitle,
        style: { color: colors.subtitle },
      })
    : null;

  const hasSuggestions = suggestions && suggestions.length > 0;
  const BoundSuggestions = hasSuggestions
    ? renderSlot(suggestionsContent, AjoraChatEmptyState.Suggestions, {
        suggestions,
        onSelectSuggestion,
        colors,
      })
    : null;

  // Render function children pattern
  if (children) {
    return (
      <React.Fragment>
        {children({
          icon: BoundIcon,
          titleContent: BoundTitle,
          subtitleContent: BoundSubtitle ?? <></>,
          suggestionsContent: BoundSuggestions ?? <></>,
          ...rest,
        })}
      </React.Fragment>
    );
  }

  return (
    <View
      style={[styles.container, { backgroundColor: colors.background }, style]}
      {...rest}
    >
      {BoundIcon}
      <View style={styles.textContainer}>
        {BoundTitle}
        {BoundSubtitle}
      </View>
      {BoundSuggestions ? (
        <HiddenByKeyboard>{BoundSuggestions}</HiddenByKeyboard>
      ) : null}
    </View>
  );
}

// ============================================================================
// Namespace Sub-components
// ============================================================================

export namespace AjoraChatEmptyState {
  export const Icon: React.FC<AjoraChatEmptyStateIconProps> = ({
    name = "sparkles",
    size = 32,
    color,
    style,
  }) => (
    <View
      style={[styles.iconContainer, style]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Ionicons name={name} size={size} color={color} />
    </View>
  );

  export const Title: React.FC<AjoraChatEmptyStateTitleProps> = ({
    children,
    style,
  }) => (
    <Text style={[styles.title, style]} accessibilityRole="header">
      {children}
    </Text>
  );

  export const Subtitle: React.FC<AjoraChatEmptyStateSubtitleProps> = ({
    children,
    style,
  }) => <Text style={[styles.subtitle, style]}>{children}</Text>;

  export const Suggestion: React.FC<AjoraChatEmptyStateSuggestionProps> = ({
    suggestion,
    onPress,
    style,
    textStyle,
    colors,
    icon,
    iconFamily,
    showDescription = true,
  }) => {
    const resolvedIcon = icon ?? suggestion.icon ?? DEFAULT_SUGGESTION_ICON;
    const title = suggestion.title || suggestion.message;
    const description = suggestion.title ? suggestion.message : null;

    return (
      <Pressable
        onPress={() => onPress?.(suggestion)}
        style={({ pressed }) => [
          styles.suggestionCard,
          {
            backgroundColor: colors?.suggestionBackground,
            borderColor: colors?.suggestionBorder,
          },
          pressed && styles.suggestionCardPressed,
          style,
        ]}
        accessibilityRole="button"
        accessibilityLabel={title}
      >
        {/* Icon */}
        <View
          style={[
            styles.suggestionIconWrapper,
            { backgroundColor: colors?.suggestionIconBackground },
          ]}
        >
          <AjoraIcon
            name={resolvedIcon}
            family={iconFamily ?? suggestion.iconFamily}
            size={20}
            color={colors?.suggestionIcon}
          />
        </View>

        {/* Text content */}
        <View style={styles.suggestionTextContainer}>
          <Text
            style={[
              styles.suggestionTitle,
              { color: colors?.suggestionText },
              textStyle,
            ]}
            numberOfLines={2}
          >
            {title}
          </Text>
          {showDescription && description && (
            <Text
              style={[
                styles.suggestionDescription,
                { color: colors?.suggestionSubtitle },
              ]}
              numberOfLines={1}
            >
              {description}
            </Text>
          )}
        </View>

        {/* Arrow indicator */}
        <View style={styles.suggestionArrow}>
          <Ionicons
            name="chevron-forward"
            size={16}
            color={colors?.suggestionArrow}
          />
        </View>
      </Pressable>
    );
  };

  export const Suggestions: React.FC<AjoraChatEmptyStateSuggestionsProps> = ({
    suggestions = [],
    onSelectSuggestion,
    style,
    colors,
  }) => {
    if (suggestions.length === 0) return null;

    return (
      <View style={[styles.suggestionsContainer, style]}>
        {suggestions.map((suggestion, index) => (
          <AjoraChatEmptyState.Suggestion
            key={suggestion.id ?? `suggestion-${index}`}
            suggestion={suggestion}
            onPress={onSelectSuggestion}
            colors={colors}
          />
        ))}
      </View>
    );
  };
}

// ============================================================================
// Styles
// ============================================================================

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
    paddingVertical: 40,
  },
  iconContainer: {
    marginBottom: 16,
  },
  textContainer: {
    alignItems: "center",
    marginBottom: 32,
    maxWidth: 320,
  },
  title: {
    fontSize: 28,
    lineHeight: 36,
    textAlign: "center",
    marginBottom: 8,
  },
  subtitle: {
    fontSize: 16,
    textAlign: "center",
    lineHeight: 22,
  },
  suggestions: {
    width: "100%",
    alignItems: "center",
  },
  suggestionsContainer: {
    width: "100%",
    maxWidth: 400,
    gap: 8,
  },
  suggestionCard: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    minHeight: 52,
  },
  suggestionCardPressed: {
    opacity: 0.6,
  },
  suggestionIconWrapper: {
    width: 28,
    height: 28,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 10,
  },
  suggestionTextContainer: {
    flex: 1,
    justifyContent: "center",
  },
  suggestionTitle: {
    fontSize: 16,
    lineHeight: 22,
  },
  suggestionDescription: {
    fontSize: 14,
    lineHeight: 20,
  },
  suggestionArrow: {
    marginLeft: 10,
  },
});

export default AjoraChatEmptyState;
