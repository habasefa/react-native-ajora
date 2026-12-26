import * as React from "react";
import { useMemo, useState } from "react";
import * as Clipboard from "expo-clipboard";
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  StyleProp,
  ViewStyle,
  } from "react-native";
import {
  useAjoraChatConfiguration,
  AjoraChatDefaultLabels,
} from "../../providers/AjoraChatConfigurationProvider";
import { UserMessage } from "../../../ag-ui";
import { renderSlot, WithSlots } from "../../lib/slots";
import RichText from "../../../markdown/RichText";
import type { MarkdownTheme } from "../../../markdown/markdownStyle";
import { AjoraIcon } from "../../lib/icons";
import { withAlpha } from "../../lib/color";
import { useAjoraTheme } from "../../providers/AjoraThemeProvider";
import { MessageAttachments } from "./MessageAttachments";
import { getUserMessageText, toPlainMentions } from "../../lib/message-text";
import type { AjoraTextRenderer } from "../../types";

// The bubble has its own padding; a first paragraph would add to it.
const BUBBLE_TEXT = { paragraph: { marginTop: 0 } };

/**
 * Whether the text can need the markdown renderer. Its native view always takes
 * the full width, and joins lines, so plain text is better off without it.
 */
const MARKDOWN = /[*_`#[\]~|<>$\\]|^\s*(?:[-+]|\d+[.)])\s|https?:|www\./m;


export interface AjoraChatUserMessageOnEditMessageProps {
  message: UserMessage;
}

export interface AjoraChatUserMessageOnSwitchToBranchProps {
  message: UserMessage;
  branchIndex: number;
  numberOfBranches: number;
}

export interface AjoraChatUserMessageColorsOverride {
  bubbleBackground?: string;
  text?: string;
  iconColor?: string;
}

interface AjoraChatUserMessageColors {
  bubbleBackground: string;
  text: string;
  iconColor: string;
}

export type AjoraChatUserMessageProps = WithSlots<
  {
    messageRenderer: typeof AjoraChatUserMessage.MessageRenderer;
    toolbar: typeof AjoraChatUserMessage.Toolbar;
    copyButton: typeof AjoraChatUserMessage.CopyButton;
    editButton: typeof AjoraChatUserMessage.EditButton;
    branchNavigation: typeof AjoraChatUserMessage.BranchNavigation;
  },
  {
    onEditMessage?: (props: AjoraChatUserMessageOnEditMessageProps) => void;
    onSwitchToBranch?: (
      props: AjoraChatUserMessageOnSwitchToBranchProps,
    ) => void;
    message: UserMessage;
    branchIndex?: number;
    numberOfBranches?: number;
    additionalToolbarItems?: React.ReactNode;
    colors?: AjoraChatUserMessageColorsOverride;
    onLongPress?: (props: { message: UserMessage }) => void;
    style?: StyleProp<ViewStyle>;
    textRenderer?: AjoraTextRenderer;
  }
>;

export function AjoraChatUserMessage({
  message,
  onEditMessage,
  branchIndex,
  numberOfBranches,
  onSwitchToBranch,
  additionalToolbarItems,

  colors: colorOverrides,
  onLongPress,
  messageRenderer,
  toolbar,
  copyButton,
  editButton,
  branchNavigation,
  children,
  style,
  textRenderer,
  ...props
}: AjoraChatUserMessageProps) {
  const flattenedContent = useMemo(
    () => getUserMessageText(message.content),
    [message.content],
  );

  const theme = useAjoraTheme();

  const colors: AjoraChatUserMessageColors = useMemo(
    () => ({
      bubbleBackground:
        colorOverrides?.bubbleBackground ?? theme.colors.userBubble,
      text: colorOverrides?.text ?? theme.colors.userBubbleText,
      iconColor: colorOverrides?.iconColor ?? theme.colors.textSecondary,
    }),
    [theme, colorOverrides],
  );

  const BoundMessageRenderer = renderSlot(
    messageRenderer,
    AjoraChatUserMessage.MessageRenderer,
    {
      content: flattenedContent,
      colors,
      onLongPress: () => onLongPress?.({ message }),
      textRenderer,
    },
  );

  const BoundCopyButton = renderSlot(
    copyButton,
    AjoraChatUserMessage.CopyButton,
    {
      onClick: () => Clipboard.setStringAsync(toPlainMentions(flattenedContent)),
      colors,
    },
  );

  const BoundEditButton = renderSlot(
    editButton,
    AjoraChatUserMessage.EditButton,
    {
      onClick: () => onEditMessage?.({ message }),
      colors,
    },
  );

  const BoundBranchNavigation = renderSlot(
    branchNavigation,
    AjoraChatUserMessage.BranchNavigation,
    {
      currentBranch: branchIndex,
      numberOfBranches,
      onSwitchToBranch,
      message,
      colors,
    },
  );

  const showBranchNavigation =
    numberOfBranches && numberOfBranches > 1 && onSwitchToBranch;

  // Copying is in the long-press menu, unless the app asks for the button.
  const showCopyButton = copyButton !== undefined;
  const hasToolbar =
    toolbar !== undefined ||
    !!additionalToolbarItems ||
    showCopyButton ||
    !!onEditMessage ||
    !!showBranchNavigation;

  const BoundToolbar = renderSlot(toolbar, AjoraChatUserMessage.Toolbar, {
    children: (
      <View style={styles.toolbarInner}>
        {additionalToolbarItems}
        {showCopyButton && BoundCopyButton}
        {onEditMessage && BoundEditButton}
        {showBranchNavigation && BoundBranchNavigation}
      </View>
    ),
  });

  if (children) {
    return (
      <React.Fragment>
        {children({
          messageRenderer: BoundMessageRenderer,
          toolbar: BoundToolbar,
          copyButton: BoundCopyButton,
          editButton: BoundEditButton,
          branchNavigation: BoundBranchNavigation,
          message,
          branchIndex,
          numberOfBranches,
          additionalToolbarItems,
        })}
      </React.Fragment>
    );
  }

  return (
    <View style={[styles.container, style]} {...props}>
      <MessageAttachments content={message.content} align="flex-end" />
      {flattenedContent.length > 0 && BoundMessageRenderer}
      {hasToolbar && BoundToolbar}
    </View>
  );
}

// eslint-disable-next-line @typescript-eslint/no-namespace
export namespace AjoraChatUserMessage {
  export const Container: React.FC<
    React.PropsWithChildren<{ style?: StyleProp<ViewStyle> }>
  > = ({ children, style, ...props }) => (
    <View style={[styles.container, style]} {...props}>
      {children}
    </View>
  );

  export const MessageRenderer: React.FC<{
    content: string;
    style?: StyleProp<ViewStyle>;
    colors?: AjoraChatUserMessageColors;
    onLongPress?: () => void;
    textRenderer?: AjoraTextRenderer;
  }> = ({
    content,
    style,
    colors,
    onLongPress,
    textRenderer,
  }) => {
    const ajoraTheme = useAjoraTheme();
    const configuration = useAjoraChatConfiguration();

    const textColor = colors?.text ?? ajoraTheme.colors.userBubbleText;
    const text = toPlainMentions(content);

    const markdownTheme = React.useMemo<MarkdownTheme>(
      () => ({
        textColor,
        mutedColor: withAlpha(textColor, 0.6),
        codeBg: withAlpha(textColor, 0.08),
        borderColor: withAlpha(textColor, 0.2),
        linkColor: textColor,
        fontSize: ajoraTheme.typography.sizes.lg,
        lineHeight: ajoraTheme.typography.sizes.lg * ajoraTheme.typography.lineHeights.normal,
      }),
      [ajoraTheme, textColor],
    );

    return (
      <Pressable
        onLongPress={onLongPress}
        delayLongPress={500}
        style={({ pressed }) => [
          styles.messageBubble,
          { backgroundColor: colors?.bubbleBackground ?? ajoraTheme.colors.userBubble },
          style,
          pressed && { opacity: 0.8 },
        ]}
      >
        {textRenderer ? (
          textRenderer({ content })
        ) : !MARKDOWN.test(text) ? (
          <Text
            selectable={configuration?.textSelectable}
            style={{
              color: textColor,
              fontSize: markdownTheme.fontSize,
              lineHeight: markdownTheme.lineHeight,
            }}
          >
            {text}
          </Text>
        ) : (
          <RichText
            text={text}
            theme={markdownTheme}
            styleOverrides={BUBBLE_TEXT}
            selectable={configuration?.textSelectable}
          />
        )}
      </Pressable>
    );
  };

  export const Toolbar: React.FC<{
    children: React.ReactNode;
    style?: StyleProp<ViewStyle>;
  }> = ({ style, children, ...props }) => (
    <View style={[styles.toolbar, style]} {...props}>
      {children}
    </View>
  );

  export const ToolbarButton: React.FC<{
    title: string;
    onPress?: () => void;
    children: React.ReactNode;
    style?: StyleProp<ViewStyle>;
  }> = ({ title, children, onPress, style, ...props }) => {
    return (
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={title}
        hitSlop={4}
        style={({ pressed }) => [
          styles.toolbarButton,
          pressed && styles.pressed,
          style,
        ]}
        {...props}
      >
        {children}
      </Pressable>
    );
  };

  export const CopyButton: React.FC<{
    onClick?: () => unknown;
    style?: StyleProp<ViewStyle>;
    colors: AjoraChatUserMessageColors;
  }> = ({ style, onClick, colors, ...props }) => {
    const config = useAjoraChatConfiguration();
    const labels = config?.labels ?? AjoraChatDefaultLabels;
    const [copied, setCopied] = useState(false);

    const handlePress = async () => {
      try {
        await onClick?.();
      } catch (error) {
        console.warn("Failed to copy message:", error);
        return;
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    };

    return (
      <ToolbarButton
        title={labels.userMessageToolbarCopyMessageLabel}
        onPress={handlePress}
        style={style}
        {...props}
      >
        <AjoraIcon
          name={copied ? "checkmark" : "copy-outline"}
          size={18}
          color={colors.iconColor}
        />
      </ToolbarButton>
    );
  };

  export const EditButton: React.FC<{
    onClick?: () => void;
    style?: StyleProp<ViewStyle>;
    colors: AjoraChatUserMessageColors;
  }> = ({ style, onClick, colors, ...props }) => {
    const config = useAjoraChatConfiguration();
    const labels = config?.labels ?? AjoraChatDefaultLabels;
    return (
      <ToolbarButton
        title={labels.userMessageToolbarEditMessageLabel}
        onPress={onClick}
        style={style}
        {...props}
      >
        <AjoraIcon name="pencil-outline" size={18} color={colors.iconColor} />
      </ToolbarButton>
    );
  };

  export const BranchNavigation: React.FC<{
    currentBranch?: number;
    numberOfBranches?: number;
    onSwitchToBranch?: (
      props: AjoraChatUserMessageOnSwitchToBranchProps,
    ) => void;
    message: UserMessage;
    style?: StyleProp<ViewStyle>;
    colors: AjoraChatUserMessageColors;
  }> = ({
    style,
    currentBranch = 0,
    numberOfBranches = 1,
    onSwitchToBranch,
    message,
    colors,
    ...props
  }) => {
    if (!numberOfBranches || numberOfBranches <= 1 || !onSwitchToBranch) {
      return null;
    }

    const canGoPrev = currentBranch > 0;
    const canGoNext = currentBranch < numberOfBranches - 1;

    return (
      <View style={[styles.branchNav, style]} {...props}>
        <Pressable
          onPress={() =>
            onSwitchToBranch?.({
              branchIndex: currentBranch - 1,
              numberOfBranches,
              message,
            })
          }
          disabled={!canGoPrev}
          style={({ pressed }) => [
            styles.navButton,
            !canGoPrev && styles.disabled,
            pressed && styles.pressed,
          ]}
        >
          <AjoraIcon name="chevron-back" size={16} color={colors.iconColor} />
        </Pressable>
        <Text style={[styles.branchText, { color: colors.iconColor }]}>
          {currentBranch + 1}/{numberOfBranches}
        </Text>

        <Pressable
          onPress={() =>
            onSwitchToBranch?.({
              branchIndex: currentBranch + 1,
              numberOfBranches,
              message,
            })
          }
          disabled={!canGoNext}
          style={({ pressed }) => [
            styles.navButton,
            !canGoNext && styles.disabled,
            pressed && styles.pressed,
          ]}
        >
          <AjoraIcon name="chevron-forward" size={16} color={colors.iconColor} />
        </Pressable>
      </View>
    );
  };
}

const styles = StyleSheet.create({
  container: {
    alignItems: "flex-end",
    paddingTop: 10,
    paddingBottom: 6,
    paddingHorizontal: 16,
  },
  messageBubble: {
    maxWidth: "85%",
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  toolbar: {
    width: "100%",
    marginTop: 4,
  },
  toolbarInner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
  },
  toolbarButton: {
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
  },
  pressed: {
    opacity: 0.5,
  },
  branchNav: {
    flexDirection: "row",
    alignItems: "center",
    marginLeft: 8,
  },
  navButton: {
    width: 32,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
  },
  branchText: {
    fontSize: 12,
    minWidth: 30,
    textAlign: "center",
  },
  disabled: {
    opacity: 0.3,
  },
});

export default AjoraChatUserMessage;
