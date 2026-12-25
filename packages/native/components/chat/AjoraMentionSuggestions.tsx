import React, { FC } from "react";
import {
  Pressable,
  Text,
  View,
  StyleSheet,
  StyleProp,
  ViewStyle,
  TextStyle,
  Platform,
  ActivityIndicator,
  ScrollView,
  useWindowDimensions,
} from "react-native";
import { SuggestionsProvidedProps } from "react-native-controlled-mentions";
import { useAjoraTheme } from "../../providers/AjoraThemeProvider";
import Ionicons, {
  type IoniconsIconName,
} from "@react-native-vector-icons/ionicons/static";

export interface MentionSuggestion {
  id: string;
  name: string;
  image?: string;
  subtitle?: string; // e.g. "Agent" or "User"
  icon?: IoniconsIconName;
}

export interface AjoraMentionSuggestionsTheme {
  container?: StyleProp<ViewStyle>;
  item?: StyleProp<ViewStyle>;
  itemText?: StyleProp<TextStyle>;
  itemSubtitle?: StyleProp<TextStyle>;
  colors?: {
    background?: string;
    text?: string;
    subtitle?: string;
    border?: string;
    highlight?: string;
  };
}

export interface AjoraMentionSuggestionsProps
  extends Omit<SuggestionsProvidedProps, "onSelect"> {
  suggestions?: MentionSuggestion[];
  theme?: AjoraMentionSuggestionsTheme;
  onSelect: (suggestion: MentionSuggestion) => void;
  /** Height from which the list scrolls. Defaults to 260, and never takes more
   *  than a quarter of the window. */
  maxHeight?: number;
  loading?: boolean;
  SuggestionItem?: React.ComponentType<any>;
  maxSuggestions?: number;
}

export const AjoraMentionSuggestions: FC<AjoraMentionSuggestionsProps> = ({
  keyword,
  onSelect,
  suggestions = [],
  theme: customTheme,
  loading,
  SuggestionItem,
  maxSuggestions = 6,
  maxHeight = 260,
}) => {
  const { height: windowHeight } = useWindowDimensions();
  const globalTheme = useAjoraTheme();

  const colors = {
    background: customTheme?.colors?.background ?? globalTheme.colors.surface,
    text: customTheme?.colors?.text ?? globalTheme.colors.text,
    subtitle: customTheme?.colors?.subtitle ?? globalTheme.colors.textSecondary,
    border: customTheme?.colors?.border ?? globalTheme.colors.border,
    highlight:
      customTheme?.colors?.highlight ?? globalTheme.colors.itemSelected,
  };

  if (keyword == null) {
    return null;
  }

  const filteredSuggestions = suggestions
    .filter((one) =>
      one.name.toLocaleLowerCase().includes(keyword.toLocaleLowerCase()),
    )
    .slice(0, maxSuggestions);

  if (filteredSuggestions.length === 0 && !loading) {
    return null;
  }

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: colors.background,
          borderColor: colors.border,
        },
        customTheme?.container,
      ]}
    >
      {loading ? (
        <View style={styles.loadingContainer}>
          <ActivityIndicator color={colors.text} />
        </View>
      ) : (
        // Without `handled`, the first tap only closes the keyboard.
        <ScrollView
          key={keyword}
          style={{ maxHeight: Math.min(maxHeight, windowHeight / 4) }}
          keyboardShouldPersistTaps="handled"
          nestedScrollEnabled
        >
          {filteredSuggestions.map((one) => {
            if (SuggestionItem) {
              return (
                <Pressable key={one.id} onPress={() => onSelect(one)}>
                  <SuggestionItem item={one} onSelect={onSelect} />
                </Pressable>
              );
            }
            return (
              <Pressable
                key={one.id}
                onPress={() => onSelect(one)}
                style={({ pressed }) => [
                  styles.item,
                  { borderBottomColor: colors.border },
                  pressed && { backgroundColor: colors.highlight },
                  customTheme?.item,
                ]}
              >
                <View style={styles.contentContainer}>
                  {one.icon && (
                    <Ionicons
                      name={one.icon}
                      size={20}
                      color={colors.text}
                      style={styles.icon}
                    />
                  )}
                  <View>
                    <Text
                      style={[
                        styles.name,
                        { color: colors.text },
                        customTheme?.itemText,
                      ]}
                    >
                      {one.name}
                    </Text>
                    {one.subtitle && (
                      <Text
                        style={[
                          styles.subtitle,
                          { color: colors.subtitle },
                          customTheme?.itemSubtitle,
                        ]}
                      >
                        {one.subtitle}
                      </Text>
                    )}
                  </View>
                </View>
              </Pressable>
            );
          })}
        </ScrollView>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    // In the layout, not floating above it: Android delivers no touches to
    // children outside their parent.
    width: "100%",
    marginBottom: 8,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
    ...Platform.select({
      ios: {
        shadowColor: "#000",
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.1,
        shadowRadius: 4,
      },
      android: {
        elevation: 4,
      },
    }),
  },
  item: {
    padding: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  contentContainer: {
    flexDirection: "row",
    alignItems: "center",
  },
  icon: {
    marginRight: 10,
  },
  name: {
    fontSize: 14,
    fontWeight: "500",
  },
  subtitle: {
    fontSize: 12,
    marginTop: 2,
  },
  loadingContainer: {
    padding: 20,
    alignItems: "center",
    justifyContent: "center",
  },
});
