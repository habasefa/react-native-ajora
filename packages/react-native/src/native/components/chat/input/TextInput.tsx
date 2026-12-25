import React, { forwardRef, useEffect } from "react";
import {
  Platform,
  StyleProp,
  StyleSheet,
  TextInput as RNTextInput,
  TextInputProps,
  TextStyle,
} from "react-native";
import { TriggersConfig, useMentions } from "react-native-controlled-mentions";
import {
  AjoraMentionSuggestions,
  type AjoraMentionSuggestionsProps,
  type MentionSuggestion,
} from "../AjoraMentionSuggestions";
import { isDark } from "../../../lib/color";
import type { AjoraChatInputTheme } from "./types";

export const LINE_HEIGHT = 20;

export interface AjoraChatTextInputProps extends Omit<TextInputProps, "style"> {
  style?: StyleProp<TextStyle>;
  testID?: string;
  colors?: AjoraChatInputTheme["colors"];
  mentionSuggestions?: MentionSuggestion[];
  onMentionSelect?: (suggestion: MentionSuggestion) => void;
  onMentionKeywordChange?: (keyword: string | null) => void;
  mentionTextStyle?: StyleProp<TextStyle>;
  mentionLoading?: boolean;
  SuggestionItem?: React.ComponentType<any>;
  /** Replaces the list of mention suggestions. */
  MentionSuggestionsComponent?: React.ComponentType<AjoraMentionSuggestionsProps>;
  getMentionPlainString?: (suggestion: MentionSuggestion) => string;
  getMentionValue?: (suggestion: MentionSuggestion) => string;
  maxSuggestions?: number;
}

export const AjoraChatTextInput = forwardRef<RNTextInput, AjoraChatTextInputProps>(
  function AjoraChatTextInput(
    {
      style,
      placeholder = "Ask Ajora...",
      testID,
      colors,
      mentionSuggestions,
      onMentionSelect,
      onMentionKeywordChange,
      value,
      onChangeText,
      getMentionPlainString,
      getMentionValue,
      MentionSuggestionsComponent = AjoraMentionSuggestions,
      ...props
    },
    ref,
  ) {
    const triggersConfig: TriggersConfig<"mention"> = {
      mention: {
        trigger: "@",
        textStyle: props.mentionTextStyle || {
          fontWeight: "bold",
          color: colors?.primary || "blue",
        },
      },
    };

    const { textInputProps, triggers } = useMentions({
      value: value ?? "",
      onChange: onChangeText || (() => {}),
      triggersConfig,
    });

    useEffect(() => {
      onMentionKeywordChange?.(triggers.mention?.keyword ?? null);
    }, [triggers.mention?.keyword, onMentionKeywordChange]);

    return (
      <>
        <MentionSuggestionsComponent
          {...triggers.mention}
          suggestions={mentionSuggestions}
          onSelect={(suggestion) => {
            triggers.mention.onSelect({
              ...suggestion,
              id: getMentionValue?.(suggestion) ?? suggestion.id,
              name: getMentionPlainString?.(suggestion) ?? suggestion.name,
            });
            onMentionSelect?.(suggestion);
          }}
          loading={props.mentionLoading}
          SuggestionItem={props.SuggestionItem}
          maxSuggestions={props.maxSuggestions}
        />

        <RNTextInput
          ref={ref}
          style={[styles.textInput, { color: colors?.text }, style]}
          placeholder={placeholder}
          placeholderTextColor={colors?.placeholder}
          selectionColor={colors?.primary}
          keyboardAppearance={
            isDark(colors?.inputBackground ?? "") ? "dark" : "light"
          }
          multiline
          textAlignVertical="top"
          autoCorrect
          autoCapitalize="sentences"
          keyboardType="default"
          scrollEnabled
          testID={testID}
          // iOS adds the placeholder of an empty input to its label itself.
          accessibilityLabel={
            Platform.OS === "ios" && !value ? undefined : placeholder
          }
          accessibilityHint="Enter your message here"
          {...props}
          {...textInputProps}
        />
      </>
    );
  },
);

AjoraChatTextInput.displayName = "AjoraChatInput.TextInput";

const styles = StyleSheet.create({
  textInput: {
    width: "100%",
    fontSize: 16,
    lineHeight: LINE_HEIGHT,
    paddingTop: 10,
    paddingBottom: 10,
    paddingHorizontal: 0,
  },
});
