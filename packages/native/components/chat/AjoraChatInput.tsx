import React, {
  useState,
  useRef,
  useEffect,
  useCallback,
  useMemo,
  forwardRef,
  useImperativeHandle,
  } from "react";
import {
  View,
  TextInput as RNTextInput,
  Pressable,
  StyleSheet,
  StyleProp,
  ViewStyle,
  TextStyle,
  TextInputProps,
  NativeSyntheticEvent,
  TextInputSubmitEditingEventData,
  Platform,
  Animated,
  AccessibilityInfo,
  Text,
  Modal,
  FlatList,
  TouchableOpacity,
  Image,
  ActivityIndicator,
  Keyboard,
} from "react-native";
import Lightbox from "react-native-lightbox-v2";
import Ionicons, {
  type IoniconsIconName,
} from "@react-native-vector-icons/ionicons/static";
import MaterialIcons, {
  type MaterialIconsIconName,
} from "@react-native-vector-icons/material-icons/static";
import Feather, {
  type FeatherIconName,
} from "@react-native-vector-icons/feather/static";
import { BottomSheetModal } from "@gorhom/bottom-sheet";
import { useReducedMotion } from "react-native-reanimated";
import {
  useAjoraChatConfiguration,
  AjoraChatDefaultLabels,
} from "../../providers/AjoraChatConfigurationProvider";
import { useAjoraTheme } from "../../providers/AjoraThemeProvider";
import {
  AttachmentSheet,
  type AttachmentOption,
  type AttachmentType,
  AgentPickerSheet,
  type AgentOption,
  ModelsSheet,
  type ModelOption,
} from "../sheets";
import {
  type FileAttachment,
  handleAttachmentSelection,
} from "../../lib/fileSystem";
import { useAjora } from "../../providers/AjoraProvider";
import { useAttachmentUploader } from "../../hooks/use-attachment-uploader";
import {
  TriggersConfig,
  useMentions,
} from "react-native-controlled-mentions";
import {
  AjoraMentionSuggestions,
  type AjoraMentionSuggestionsProps,
  MentionSuggestion,
} from "./AjoraMentionSuggestions";

// ============================================================================
// Types & Interfaces
// ============================================================================

export type AjoraChatInputMode = "input" | "transcribe" | "processing";

/**
 * Attachment preview item
 */
export type AttachmentPreviewItem = FileAttachment;

/**
 * Agent type option for selection
 */
export interface AgentTypeOption {
  id: string;
  label: string;
  description?: string;
  icon?: IoniconsIconName;
}

/**
 * Theme configuration for AjoraChatInput styling
 */
export interface AjoraChatInputTheme {
  /** Main container style */
  container?: StyleProp<ViewStyle>;
  /** Inner wrapper for the input area */
  inputWrapper?: StyleProp<ViewStyle>;
  /** Text input style */
  textInput?: StyleProp<TextStyle>;
  /** Toolbar container (left side buttons) */
  toolbarContainer?: StyleProp<ViewStyle>;
  /** Actions container (right side buttons) */
  actionsContainer?: StyleProp<ViewStyle>;
  /** Icon button base style */
  iconButton?: StyleProp<ViewStyle>;
  /** Agent selector pill style */
  agentSelector?: StyleProp<ViewStyle>;
  /** Agent selector text style */
  agentSelectorText?: StyleProp<TextStyle>;
  /** Send button style */
  sendButton?: StyleProp<ViewStyle>;
  /** Stop button style */
  stopButton?: StyleProp<ViewStyle>;
  /** Mic button style */
  micButton?: StyleProp<ViewStyle>;
  /** Color scheme */
  colors?: {
    background?: string;
    inputBackground?: string;
    text?: string;
    placeholder?: string;
    primary?: string;
    secondary?: string;
    accent?: string;
    iconDefault?: string;
    iconActive?: string;
    border?: string;
    error?: string;
  };
}

// Hardcoded defaults removed in favor of global theme inheritance
// To customize colors, use the `theme` prop or override global AjoraTheme
export interface AjoraChatInputProps {
  /** Current input mode */
  mode?: AjoraChatInputMode;
  /** Whether auto-focus is enabled */
  autoFocus?: boolean;
  /** Shrink to a single row while the composer is empty and not focused. Has no
   *  effect with a custom `textInput`. */
  compactWhenIdle?: boolean;
  /** `"input"` keeps the disclaimer under the composer. `"list"` shows it after
   *  the last message, where it scrolls with the conversation. */
  disclaimerPlacement?: "input" | "list";
  /**
   * Callback when message is submitted. The composer clears itself right
   * away; if the message turns out not to be accepted, call `restore` to put
   * it back. It returns `false`, and changes nothing, when the user has
   * already started another message.
   */
  onSubmitMessage?: (
    value: string,
    attachments?: FileAttachment[],
    restore?: () => boolean,
  ) => void;
  /** Callback to stop the current operation */
  onStop?: () => void;
  /** Whether the agent is currently running */
  isRunning?: boolean;
  /** Callback when transcription starts */
  onStartTranscribe?: () => void;
  /** @deprecated Never called; wire cancel into your own `audioRecorder`. */
  onCancelTranscribe?: () => void;
  /** @deprecated Never called; wire finish into your own `audioRecorder`. */
  onFinishTranscribe?: () => void;
  /** Controlled value */
  value?: string;
  /** Callback when value changes */
  onChange?: (value: string) => void;
  /** Custom theme overrides */
  theme?: AjoraChatInputTheme;
  /** Maximum number of lines before scrolling */
  maxLines?: number;
  /** Placeholder text override */
  placeholder?: string;
  /** Test ID for testing */
  testID?: string;
  /** Whether to use dark mode */
  darkMode?: boolean;
  /** Show agent type selector */
  showAgentSelector?: boolean;
  /** List of suggestions for mentions */
  mentionSuggestions?: MentionSuggestion[];
  /** Callback when a mention suggestion is selected */
  onMentionSelect?: (suggestion: MentionSuggestion) => void;
  /** Callback when the mention keyword changes */
  onMentionKeywordChange?: (keyword: string | null) => void;
  /** Show add button */
  showAddButton?: boolean;
  /** Callback when add button is pressed */
  onAddPress?: () => void;
  /** Show settings button */
  showSettingsButton?: boolean;
  /** Callback when settings button is pressed */
  onSettingsPress?: () => void;
  /** Replaces the settings button and with it the built-in agent picker. */
  settingsButton?: React.ReactElement;
  /** Style for mention text in input */
  mentionTextStyle?: StyleProp<TextStyle>;
  /** Whether mentions are loading */
  mentionLoading?: boolean;
  /** Custom component to render suggestion item */
  SuggestionItem?: React.ComponentType<any>;
  /** Replaces the list of mention suggestions. */
  MentionSuggestionsComponent?: React.ComponentType<AjoraMentionSuggestionsProps>;
  /** Function to get string representation of mention for input */
  getMentionPlainString?: (suggestion: MentionSuggestion) => string;
  /** Function to get value of mention */
  getMentionValue?: (suggestion: MentionSuggestion) => string;
  /** Maximum number of suggestions to display */
  maxSuggestions?: number;
  /** Custom text input component */
  textInput?: React.ReactElement;
  /** Custom send button component */
  sendButton?: React.ReactElement;
  /** Custom stop button component */
  stopButton?: React.ReactElement;
  /** Custom start transcribe button component */
  startTranscribeButton?: React.ReactElement;
  /** Recorder shown instead of the text input while `mode` is "transcribe" */
  audioRecorder?: React.ReactElement;
  /** Render function for custom layout */
  children?: (props: AjoraChatInputChildrenArgs) => React.ReactNode;
  /** Container style */
  style?: StyleProp<ViewStyle>;
  /** Callback when an attachment type is selected */
  onAttachmentSelect?: (type: AttachmentType) => void;
  /** Choices in the built-in attachment sheet. */
  attachmentOptions?: AttachmentOption[];
  /** Replaces the attachment sheet. Files chosen through `onSelect` are checked
   *  and uploaded as usual. */
  attachmentPicker?: React.ComponentType<AttachmentPickerProps>;
  /** Callback when an agent is selected from the picker */
  onAgentSelect?: (agent: AgentOption) => void;
  /** Currently selected agent ID for the agent picker */
  selectedAgentId?: string;
  /** Custom agent options for the agent picker */
  agents?: AgentOption[];
  /** Callback when a model is selected */
  onModelSelect?: (model: ModelOption) => void;
  /** Currently selected model ID */
  selectedModelId?: string;
  /** Custom model options */
  models?: ModelOption[];
  /** Called when an attachment is rejected by validation (size/MIME/count). */
  onAttachmentRejected?: (
    rejections: Array<{ file: FileAttachment; reason: string }>,
  ) => void;

  // ========================================================================
  // Icons Customization
  // ========================================================================

  /** Custom icons to override default icons */
  icons?: {
    /** Custom send icon */
    send?:
      | React.ReactNode
      | ((props: { size: number; color: string }) => React.ReactNode);
    /** Custom stop icon */
    stop?:
      | React.ReactNode
      | ((props: { size: number; color: string }) => React.ReactNode);
    /** Custom attachment/add icon */
    attachment?:
      | React.ReactNode
      | ((props: { size: number; color: string }) => React.ReactNode);
    /** Custom microphone icon */
    microphone?:
      | React.ReactNode
      | ((props: { size: number; color: string }) => React.ReactNode);
    /** Custom model selector icon */
    model?:
      | React.ReactNode
      | ((props: { size: number; color: string }) => React.ReactNode);
    /** Custom agent selector icon */
    agent?:
      | React.ReactNode
      | ((props: { size: number; color: string }) => React.ReactNode);
    /** Custom settings icon */
    settings?:
      | React.ReactNode
      | ((props: { size: number; color: string }) => React.ReactNode);
  };
}

export interface AttachmentPickerProps {
  visible: boolean;
  /** The add button, to place a menu next to it. */
  anchorRef: React.RefObject<View | null>;
  onClose: () => void;
  onSelect: (type: AttachmentType) => void;
}

/**
 * Child render function arguments
 */
export interface AjoraChatInputChildrenArgs {
  textInput: React.ReactElement;
  sendButton: React.ReactElement;
  stopButton: React.ReactElement;
  startTranscribeButton: React.ReactElement;
  audioRecorder: React.ReactElement | null;
  agentSelector: React.ReactElement;
  addButton: React.ReactElement | null;
  settingsButton: React.ReactElement;
  attachmentPreview: React.ReactElement | null;
  mode: AjoraChatInputMode;
  isRunning: boolean;
  value: string;
  canSend: boolean;
  canStop: boolean;
  colors: Required<NonNullable<AjoraChatInputTheme["colors"]>>;
  attachments: AttachmentPreviewItem[];
}

/**
 * Ref handle for imperative actions
 */
export interface AjoraChatInputRef {
  focus: () => void;
  blur: () => void;
  clear: () => void;
  getValue: () => string;
}

// ============================================================================
// Constants
// ============================================================================

const INPUT_MIN_HEIGHT = 42;
const INPUT_MAX_HEIGHT = 120;
const LINE_HEIGHT = 20;
const ICON_SIZE = 22;
const BUTTON_SIZE = 40;
const INPUT_PADDING_HORIZONTAL = 16;
const MODEL_NAME_MAX_CHARS = 18;

const truncateModelName = (name: string): string =>
  name.length > MODEL_NAME_MAX_CHARS
    ? `${name.slice(0, MODEL_NAME_MAX_CHARS).trimEnd()}…`
    : name;

// ============================================================================
// Sub-Component Props Types
// ============================================================================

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

export interface AjoraChatIconButtonProps {
  onPress?: () => void;
  disabled?: boolean;
  icon: IoniconsIconName;
  iconFamily?: "ionicons" | "material" | "feather";
  size?: number;
  color?: string;
  activeColor?: string;
  isActive?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  accessibilityLabel?: string;
}

export interface AgentSelectorProps {
  options: AgentTypeOption[];
  selectedId?: string;
  onSelect: (option: AgentTypeOption) => void;
  colors: Required<NonNullable<AjoraChatInputTheme["colors"]>>;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

// ============================================================================
// Sub-Components
// ============================================================================

/**
 * TextInput sub-component
 */
const AjoraChatTextInput = forwardRef<RNTextInput, AjoraChatTextInputProps>(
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
            if (getMentionPlainString) {
              getMentionPlainString(suggestion);
            }
            if (getMentionValue) {
              getMentionValue(suggestion);
            }

            if (triggers.mention.onSelect) {
              triggers.mention.onSelect(suggestion);
            }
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
          multiline
          textAlignVertical="top"
          autoCorrect
          autoCapitalize="sentences"
          keyboardType="default"
          scrollEnabled
          testID={testID}
          accessibilityLabel={placeholder}
          accessibilityHint="Enter your message here"
          {...props}
          {...textInputProps}
        />
      </>
    );
  },
);

AjoraChatTextInput.displayName = "AjoraChatInput.TextInput";

/**
 * Icon Button sub-component
 */
const AjoraChatIconButton: React.FC<AjoraChatIconButtonProps> = ({
  onPress,
  disabled = false,
  icon,
  iconFamily = "ionicons",
  size = ICON_SIZE,
  color,
  activeColor,
  isActive = false,
  style,
  testID,
  accessibilityLabel,
}) => {
  const iconColor = isActive ? (activeColor ?? color) : color;

  const renderIcon = () => {
    switch (iconFamily) {
      case "material":
        return (
          <MaterialIcons
            name={icon as MaterialIconsIconName}
            size={size}
            color={iconColor}
          />
        );
      case "feather":
        return (
          <Feather
            name={icon as FeatherIconName}
            size={size}
            color={iconColor}
          />
        );
      default:
        return <Ionicons name={icon} size={size} color={iconColor} />;
    }
  };

  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        styles.iconButton,
        style,
        pressed && !disabled && styles.buttonPressed,
        disabled && styles.buttonDisabled,
      ]}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
    >
      {renderIcon()}
    </Pressable>
  );
};

AjoraChatIconButton.displayName = "AjoraChatInput.IconButton";

/**
 * Agent Type Selector sub-component
 */
const AgentSelector: React.FC<AgentSelectorProps> = ({
  options,
  selectedId,
  onSelect,
  colors,
  style,
  testID,
}) => {
  const [modalVisible, setModalVisible] = useState(false);
  const selectedOption =
    options.find((opt) => opt.id === selectedId) ?? options[0];

  const handleSelect = (option: AgentTypeOption) => {
    onSelect(option);
    setModalVisible(false);
  };

  return (
    <>
      <Pressable
        onPress={() => setModalVisible(true)}
        style={({ pressed }) => [
          styles.agentSelector,
          { borderColor: colors.border },
          style,
          pressed && styles.buttonPressed,
        ]}
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={`Agent type: ${selectedOption?.label}`}
        accessibilityHint="Tap to change agent type"
      >
        {selectedOption?.icon && (
          <Ionicons
            name={selectedOption.icon}
            size={14}
            color={colors.iconActive}
            style={styles.agentSelectorIcon}
          />
        )}
        <Text style={[styles.agentSelectorText, { color: colors.text }]}>
          {selectedOption?.label ?? "Select"}
        </Text>
        <Ionicons name="chevron-down" size={14} color={colors.iconDefault} />
      </Pressable>

      <Modal
        visible={modalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setModalVisible(false)}
      >
        <Pressable
          style={styles.modalOverlay}
          onPress={() => setModalVisible(false)}
        >
          <View
            style={[
              styles.modalContent,
              { backgroundColor: colors.inputBackground },
            ]}
          >
            <Text style={[styles.modalTitle, { color: colors.text }]}>
              Select Agent Type
            </Text>
            <FlatList
              data={options}
              keyExtractor={(item) => item.id}
              renderItem={({ item }) => (
                <TouchableOpacity
                  style={[
                    styles.modalOption,
                    item.id === selectedId && {
                      backgroundColor: colors.secondary,
                    },
                  ]}
                  onPress={() => handleSelect(item)}
                >
                  {item.icon && (
                    <Ionicons
                      name={item.icon}
                      size={20}
                      color={
                        item.id === selectedId
                          ? colors.primary
                          : colors.iconDefault
                      }
                      style={styles.modalOptionIcon}
                    />
                  )}
                  <View style={styles.modalOptionText}>
                    <Text
                      style={[
                        styles.modalOptionLabel,
                        { color: colors.text },
                        item.id === selectedId && { color: colors.primary },
                      ]}
                    >
                      {item.label}
                    </Text>
                    {item.description && (
                      <Text
                        style={[
                          styles.modalOptionDescription,
                          { color: colors.placeholder },
                        ]}
                      >
                        {item.description}
                      </Text>
                    )}
                  </View>
                  {item.id === selectedId && (
                    <Ionicons
                      name="checkmark"
                      size={20}
                      color={colors.primary}
                    />
                  )}
                </TouchableOpacity>
              )}
            />
          </View>
        </Pressable>
      </Modal>
    </>
  );
};

AgentSelector.displayName = "AjoraChatInput.AgentSelector";

// ============================================================================
// Attachment Preview Sub-Component
// ============================================================================

interface AttachmentPreviewProps {
  attachments: AttachmentPreviewItem[];
  onRemove: (id: string) => void;
  /** Uploads a failed attachment again. */
  onRetry?: (id: string) => void;
  colors: Required<NonNullable<AjoraChatInputTheme["colors"]>>;
  testID?: string;
}

const ATTACHMENT_PREVIEW_SIZE = 56;

/**
 * Attachment Preview sub-component - shows image thumbnails with upload spinner
 */
const AttachmentPreview: React.FC<AttachmentPreviewProps> = ({
  attachments,
  onRemove,
  onRetry,
  colors,
  testID,
}) => {
  const labels = useAjoraChatConfiguration()?.labels ?? AjoraChatDefaultLabels;

  if (!attachments || attachments.length === 0) return null;

  return (
    <View style={attachmentPreviewStyles.container} testID={testID}>
      {attachments.map((attachment) => (
        <View key={attachment.id} style={attachmentPreviewStyles.itemWrapper}>
          {/* Image Thumbnail */}
          <View
            style={[
              attachmentPreviewStyles.thumbnailContainer,
              { backgroundColor: colors.secondary },
            ]}
          >
            {attachment.type === "image" && attachment.uri ? (
              // @ts-expect-error - Lightbox types are incomplete
              <Lightbox
                renderContent={() => (
                  <Image
                    source={{ uri: attachment.uri }}
                    style={{
                      width: "100%",
                      height: "100%",
                      resizeMode: "contain",
                    }}
                  />
                )}
                activeProps={{
                  style: { flex: 1, width: "100%", height: "100%" },
                }}
                underlayColor="transparent"
                style={attachmentPreviewStyles.thumbnail}
              >
                <Image
                  source={{ uri: attachment.uri }}
                  style={attachmentPreviewStyles.thumbnail}
                  resizeMode="cover"
                  accessibilityLabel={
                    attachment.displayName || "Attached image"
                  }
                />
              </Lightbox>
            ) : (
              <View
                style={[
                  attachmentPreviewStyles.filePlaceholder,
                  { backgroundColor: colors.secondary },
                ]}
              >
                <Ionicons
                  name={
                    attachment.type === "document"
                      ? "document-text-outline"
                      : "document-outline"
                  }
                  size={24}
                  color={colors.iconDefault}
                />
              </View>
            )}

            {/* Upload Spinner Overlay */}
            {attachment.uploadState === "uploading" && (
              <View
                style={[
                  attachmentPreviewStyles.spinnerOverlay,
                  { backgroundColor: "rgba(0, 0, 0, 0.5)" },
                ]}
              >
                <ActivityIndicator
                  size="small"
                  color={colors.background}
                  accessibilityLabel="Uploading attachment"
                />
                {attachment.uploadProgress !== undefined && (
                  <Text
                    style={{
                      color: colors.background,
                      fontSize: 10,
                      marginTop: 4,
                      fontWeight: "600",
                    }}
                  >
                    {Math.round(attachment.uploadProgress)}%
                  </Text>
                )}
              </View>
            )}

            {/* Error indicator */}
            {attachment.uploadState === "error" &&
              (onRetry && attachment.uploadError?.retryable !== false ? (
                <Pressable
                  onPress={() => onRetry(attachment.id)}
                  style={[
                    attachmentPreviewStyles.spinnerOverlay,
                    { backgroundColor: colors.error, opacity: 0.8 },
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel={labels.attachmentRetryLabel}
                  accessibilityHint={attachment.uploadError?.message}
                >
                  <Ionicons
                    name="refresh"
                    size={24}
                    color={colors.background}
                  />
                </Pressable>
              ) : (
                <View
                  style={[
                    attachmentPreviewStyles.spinnerOverlay,
                    // Use error color with opacity for error state
                    { backgroundColor: colors.error, opacity: 0.8 },
                  ]}
                >
                  <Ionicons
                    name="alert-circle"
                    size={20}
                    color={colors.background}
                  />
                </View>
              ))}
          </View>

          {/* Remove Button */}
          <Pressable
            onPress={() => onRemove(attachment.id)}
            style={({ pressed }) => [
              attachmentPreviewStyles.removeButton,
              { backgroundColor: colors.inputBackground },
              pressed && { opacity: 0.7, transform: [{ scale: 0.9 }] },
            ]}
            accessibilityLabel="Remove attachment"
            accessibilityRole="button"
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <Ionicons name="close" size={14} color={colors.text} />
          </Pressable>
        </View>
      ))}
    </View>
  );
};

AttachmentPreview.displayName = "AjoraChatInput.AttachmentPreview";

const attachmentPreviewStyles = StyleSheet.create({
  container: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginBottom: 8,
  },
  itemWrapper: {
    position: "relative",
  },
  thumbnailContainer: {
    width: ATTACHMENT_PREVIEW_SIZE,
    height: ATTACHMENT_PREVIEW_SIZE,
    borderRadius: 12,
    overflow: "hidden",
  },
  thumbnail: {
    width: "100%",
    height: "100%",
  },
  filePlaceholder: {
    width: "100%",
    height: "100%",
    alignItems: "center",
    justifyContent: "center",
  },
  spinnerOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 12,
  },
  removeButton: {
    position: "absolute",
    top: -6,
    right: -6,
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2,
    borderColor: "rgba(0,0,0,0.1)",
    ...Platform.select({
      ios: {
        shadowColor: "#000",
        shadowOffset: { width: 0, height: 1 },
        shadowOpacity: 0.2,
        shadowRadius: 2,
      },
      android: {
        elevation: 3,
      },
    }),
  },
});

// ============================================================================
// Main Component
// ============================================================================

const AjoraChatInputComponent = forwardRef<
  AjoraChatInputRef,
  AjoraChatInputProps
>(function AjoraChatInputComponent(
  {
    mode = "input",
    autoFocus = false,
    compactWhenIdle = false,
    disclaimerPlacement = "input",
    onSubmitMessage,
    onStop,
    isRunning = false,
    onStartTranscribe,
    value,
    onChange,
    theme,
    maxLines = 5,
    placeholder,
    testID = "ajora-chat-input",
    showAgentSelector = true,
    showAddButton = true,
    onAddPress,
    showSettingsButton = true,
    onSettingsPress,
    settingsButton: customSettingsButton,
    textInput: customTextInput,
    sendButton: customSendButton,
    stopButton: customStopButton,
    startTranscribeButton: customStartTranscribeButton,
    audioRecorder = null,
    children,
    style,
    onAttachmentSelect,
    attachmentOptions,
    attachmentPicker: AttachmentPicker,
    onAgentSelect,
    selectedAgentId,
    agents,
    onModelSelect,
    selectedModelId,
    models,
    onAttachmentRejected,
    icons,
    mentionSuggestions,
    onMentionSelect,
    onMentionKeywordChange,
    mentionTextStyle,
    mentionLoading,
    SuggestionItem,
    MentionSuggestionsComponent,
    getMentionPlainString,
    getMentionValue,
    maxSuggestions,
  },
  ref,
) {
  // ========================================================================
  // State & Refs
  // ========================================================================

  const isControlled = value !== undefined;
  const isModelControlled = selectedModelId !== undefined;
  const [internalValue, setInternalValue] = useState<string>(() => value ?? "");
  // Default to the first model if no selectedModelId provided
  const defaultModelId = models?.[0]?.id ?? "";
  const [internalModelId, setInternalModelId] = useState<string>(
    selectedModelId ?? defaultModelId,
  );
  const inputRef = useRef<RNTextInput>(null);
  const [isFocused, setIsFocused] = useState(false);
  const isReducedMotion = useReducedMotion();
  const shapeAnim = useRef(new Animated.Value(1)).current;
  const fadeAnim = useRef(new Animated.Value(1)).current;

  // Bottom Sheet Modal refs
  const attachmentSheetRef = useRef<BottomSheetModal>(null);
  const addButtonRef = useRef<View>(null);
  const [isAttachmentPickerOpen, setIsAttachmentPickerOpen] = useState(false);
  const agentPickerSheetRef = useRef<BottomSheetModal>(null);
  const modelsSheetRef = useRef<BottomSheetModal>(null);

  // ========================================================================
  // Configuration
  // ========================================================================

  const config = useAjoraChatConfiguration();
  const labels = config?.labels ?? AjoraChatDefaultLabels;

  // Get global theme from context
  const globalTheme = useAjoraTheme();

  // Colors based on theme - priority: local theme prop > global theme > darkMode default
  // Colors based on theme - priority: local theme prop > global theme > defaults
  const colors = useMemo(() => {
    // Map global theme colors to input color format
    const defaultColors = {
      background: globalTheme.colors.background,
      inputBackground: globalTheme.colors.inputBackground, // Or surface if preferred
      text: globalTheme.colors.text,
      placeholder: globalTheme.colors.placeholder, // Ensure placeholder defined in global map
      primary: globalTheme.colors.primary,
      secondary: globalTheme.colors.surface, // Map surface to secondary (often button backgrounds)
      accent: globalTheme.colors.primaryVariant,
      iconDefault: globalTheme.colors.iconDefault,
      iconActive: globalTheme.colors.iconActive,
      border: globalTheme.colors.border,
      error: globalTheme.colors.error,
    };

    return { ...defaultColors, ...theme?.colors } as Required<
      NonNullable<AjoraChatInputTheme["colors"]>
    >;
  }, [globalTheme, theme?.colors]);

  // ========================================================================
  // Attachment Uploader
  // ========================================================================

  const {
    uploadAttachment,
    attachmentLimits,
    attachmentsEnabled,
  } = useAjora();

  const uploader = useAttachmentUploader({
    uploadAttachment,
    limits: attachmentLimits,
  });

  // ========================================================================
  // Derived State
  // ========================================================================

  const resolvedValue = isControlled ? (value ?? "") : internalValue;
  const isProcessing = mode !== "transcribe" && isRunning;
  const hasAttachments = uploader.attachments.length > 0;
  const isCompact =
    compactWhenIdle &&
    !customTextInput &&
    !isFocused &&
    mode !== "transcribe" &&
    resolvedValue.trim().length === 0 &&
    !hasAttachments;
  const canSend =
    (resolvedValue.trim().length > 0 || hasAttachments) &&
    !!onSubmitMessage &&
    !uploader.isUploading &&
    !uploader.hasErrors;
  const canStop = !!onStop;
  const maxHeight = Math.min(maxLines * LINE_HEIGHT + 20, INPUT_MAX_HEIGHT);

  // Model selection - single source of truth
  const resolvedModelId = isModelControlled ? selectedModelId : internalModelId;
  const selectedModel = useMemo(() => {
    if (!resolvedModelId) return null;
    return models?.find((m) => m.id === resolvedModelId) ?? null;
  }, [resolvedModelId, models]);

  // ========================================================================
  // Effects
  // ========================================================================

  useEffect(() => {
    if (!isControlled && value !== undefined) {
      setInternalValue(value);
    }
  }, [isControlled, value]);

  useEffect(() => {
    if (autoFocus && mode === "input") {
      const timer = setTimeout(() => {
        inputRef.current?.focus();
      }, 100);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [autoFocus, mode]);

  useEffect(() => {
    Animated.timing(fadeAnim, {
      toValue: 1,
      duration: 200,
      useNativeDriver: true,
    }).start();
  }, [mode, fadeAnim]);

  // Android's back button closes the keyboard and leaves the input focused.
  useEffect(() => {
    if (!compactWhenIdle) return undefined;
    const subscription = Keyboard.addListener("keyboardDidHide", () =>
      inputRef.current?.blur(),
    );
    return () => subscription.remove();
  }, [compactWhenIdle]);

  // Fades instead of animating the layout, which would run during streaming.
  const wasCompactRef = useRef(isCompact);
  useEffect(() => {
    if (wasCompactRef.current === isCompact) return;
    wasCompactRef.current = isCompact;
    if (isReducedMotion) return;
    shapeAnim.setValue(0.5);
    Animated.timing(shapeAnim, {
      toValue: 1,
      duration: 180,
      useNativeDriver: true,
    }).start();
  }, [isCompact, isReducedMotion, shapeAnim]);

  useEffect(() => {
    if (isRunning) {
      AccessibilityInfo.announceForAccessibility("Processing message");
    }
  }, [isRunning]);

  // ========================================================================
  // Imperative Handle
  // ========================================================================

  useImperativeHandle(
    ref,
    () => ({
      focus: () => inputRef.current?.focus(),
      blur: () => inputRef.current?.blur(),
      clear: () => {
        if (!isControlled) {
          setInternalValue("");
        }
        onChange?.("");
      },
      getValue: () => resolvedValue,
    }),
    [isControlled, onChange, resolvedValue],
  );

  // ========================================================================
  // Handlers
  // ========================================================================

  const handleChangeText = useCallback(
    (text: string) => {
      if (!isControlled) {
        setInternalValue(text);
      }
      onChange?.(text);
    },
    [isControlled, onChange],
  );

  const clearInputValue = useCallback(() => {
    if (!isControlled) {
      setInternalValue("");
    }
    onChange?.("");
  }, [isControlled, onChange]);

  // Read by `restore`, which runs after the composer has re-rendered.
  const latestRef = useRef({ value: resolvedValue, hasAttachments });
  latestRef.current = { value: resolvedValue, hasAttachments };
  const handleChangeTextRef = useRef(handleChangeText);
  handleChangeTextRef.current = handleChangeText;
  const isMountedRef = useRef(false);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const handleSend = useCallback(() => {
    if (!canSend) return;

    const trimmedValue = resolvedValue.trim();
    // Snapshot attachments BEFORE clearing — clear() aborts in-flight uploads
    // and empties the list. The snapshot is safe to pass along because every
    // entry is already in "uploaded" state (guaranteed by canSend).
    const toSend = uploader.attachments;
    const restore = () => {
      const { value: typedSince, hasAttachments: attachedSince } =
        latestRef.current;
      if (!isMountedRef.current || typedSince.trim() || attachedSince) {
        return false;
      }
      handleChangeTextRef.current(resolvedValue);
      uploader.restore(toSend);
      return true;
    };
    onSubmitMessage?.(trimmedValue, toSend, restore);
    clearInputValue();
    uploader.clear();

    requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
  }, [
    canSend,
    resolvedValue,
    uploader,
    onSubmitMessage,
    clearInputValue,
  ]);

  const handleStop = useCallback(() => {
    onStop?.();
  }, [onStop]);

  const handleSubmitEditing = useCallback(
    (_event: NativeSyntheticEvent<TextInputSubmitEditingEventData>) => {
      if (isProcessing) {
        handleStop();
      } else {
        handleSend();
      }
    },
    [isProcessing, handleSend, handleStop],
  );

  // ========================================================================
  // Bottom Sheet Handlers
  // ========================================================================

  const handleOpenAttachmentSheet = useCallback(() => {
    Keyboard.dismiss();
    if (AttachmentPicker) setIsAttachmentPickerOpen(true);
    else attachmentSheetRef.current?.present();
    onAddPress?.();
  }, [AttachmentPicker, onAddPress]);

  const handleOpenAgentPickerSheet = useCallback(() => {
    Keyboard.dismiss();
    agentPickerSheetRef.current?.present();
    onSettingsPress?.();
  }, [onSettingsPress]);

  const handleOpenModelsSheet = useCallback(() => {
    Keyboard.dismiss();
    modelsSheetRef.current?.present();
  }, []);

  const handleAttachmentSelect = useCallback(
    async (type: AttachmentType) => {
      onAttachmentSelect?.(type);
      attachmentSheetRef.current?.close();

      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const result = await handleAttachmentSelection(type as any);

        if (!result.success) {
          if (result.error) {
            console.error("Attachment selection failed:", result.error);
          }
          return;
        }

        const files =
          result.attachments ??
          (result.attachment ? [result.attachment] : []);
        if (files.length === 0) return;

        const { rejected } = uploader.add(files);
        if (rejected.length > 0) {
          onAttachmentRejected?.(rejected);
        }
      } catch (error) {
        console.error("Attachment selection failed:", error);
      }
    },
    [onAttachmentSelect, onAttachmentRejected, uploader],
  );

  const handleAgentSelect = useCallback(
    (agent: AgentOption) => {
      onAgentSelect?.(agent);
    },
    [onAgentSelect],
  );

  const handleModelSelect = useCallback(
    (model: ModelOption) => {
      if (!isModelControlled) {
        setInternalModelId(model.id);
      }
      onModelSelect?.(model);
    },
    [onModelSelect, isModelControlled],
  );

  const handleRemoveAttachment = useCallback(
    (attachmentId: string) => {
      uploader.remove(attachmentId);
    },
    [uploader],
  );

  // ========================================================================
  // Computed Styles
  // ========================================================================

  const computedStyles = useMemo(
    () => ({
      container: [styles.container, theme?.container, style],
      inputWrapper: [
        styles.inputWrapper,
        {
          backgroundColor: colors.inputBackground,
          borderColor: colors.border,
        },
        theme?.inputWrapper,
      ],
      textInput: [
        styles.textInput,
        { minHeight: INPUT_MIN_HEIGHT, maxHeight, color: colors.text },
        theme?.textInput,
      ],
      toolbarContainer: [styles.toolbarContainer, theme?.toolbarContainer],
      actionsContainer: [styles.actionsContainer, theme?.actionsContainer],
    }),
    [colors, theme, style, maxHeight],
  );

  // ========================================================================
  // Render Elements
  // ========================================================================

  const textInputElement = customTextInput ?? (
    <AjoraChatTextInput
      ref={inputRef}
      value={resolvedValue}
      onChangeText={handleChangeText}
      onSubmitEditing={handleSubmitEditing}
      editable={!isRunning && mode !== "processing"}
      autoFocus={autoFocus}
      onFocus={() => setIsFocused(true)}
      onBlur={() => setIsFocused(false)}
      placeholder={placeholder ?? labels.chatInputPlaceholder}
      style={computedStyles.textInput}
      colors={colors}
      testID={`${testID}-text-input`}
      mentionSuggestions={mentionSuggestions}
      onMentionSelect={onMentionSelect}
      onMentionKeywordChange={onMentionKeywordChange}
      mentionTextStyle={mentionTextStyle}
      mentionLoading={mentionLoading}
      SuggestionItem={SuggestionItem}
      MentionSuggestionsComponent={MentionSuggestionsComponent}
      getMentionPlainString={getMentionPlainString}
      getMentionValue={getMentionValue}
      maxSuggestions={maxSuggestions}
    />
  );

  const addButtonElement = attachmentsEnabled ? (
    <View ref={addButtonRef} collapsable={false}>
      <AjoraChatIconButton
        onPress={handleOpenAttachmentSheet}
        icon="add"
        color={colors.iconDefault}
        activeColor={colors.iconActive}
        testID={`${testID}-add-button`}
        accessibilityLabel="Add attachment"
      />
    </View>
  ) : null;

  const settingsButtonElement = customSettingsButton ?? (
    <AjoraChatIconButton
      onPress={handleOpenAgentPickerSheet}
      icon="options"
      color={colors.iconDefault}
      activeColor={colors.iconActive}
      testID={`${testID}-settings-button`}
      accessibilityLabel="Settings"
    />
  );

  const agentSelectorElement = icons?.model ? (
    <Pressable
      onPress={handleOpenModelsSheet}
      style={({ pressed }) => [
        styles.agentSelector,
        { borderColor: colors.border },
        pressed && styles.buttonPressed,
      ]}
      testID={`${testID}-agent-selector`}
      accessibilityRole="button"
      accessibilityLabel={`Selected model: ${selectedModel?.name ?? "Select model"}`}
      accessibilityHint="Tap to select AI model"
    >
      {typeof icons.model === "function"
        ? icons.model({ size: 14, color: colors.iconActive })
        : icons.model}
      <Text
        style={[styles.agentSelectorText, { color: colors.text }]}
        numberOfLines={1}
      >
        {truncateModelName(selectedModel?.name ?? "Select Model")}
      </Text>
      <Ionicons name="chevron-down" size={14} color={colors.iconDefault} />
    </Pressable>
  ) : (
    <Pressable
      onPress={handleOpenModelsSheet}
      style={({ pressed }) => [
        styles.agentSelector,
        { borderColor: colors.border },
        pressed && styles.buttonPressed,
      ]}
      testID={`${testID}-agent-selector`}
      accessibilityRole="button"
      accessibilityLabel={`Selected model: ${selectedModel?.name ?? "Select model"}`}
      accessibilityHint="Tap to select AI model"
    >
      <Text
        style={[styles.agentSelectorText, { color: colors.text }]}
        numberOfLines={1}
      >
        {truncateModelName(selectedModel?.name ?? "Select Model")}
      </Text>
      <Ionicons name="chevron-down" size={14} color={colors.iconDefault} />
    </Pressable>
  );

  const micButtonElement = customStartTranscribeButton ?? (
    <AjoraChatIconButton
      onPress={onStartTranscribe}
      disabled={isRunning}
      icon="mic-outline"
      color={colors.iconDefault}
      activeColor={colors.iconActive}
      style={[styles.circleButton, { backgroundColor: colors.secondary }]}
      testID={`${testID}-mic-button`}
      accessibilityLabel="Voice input"
    />
  );

  const sendButtonElement =
    customSendButton ??
    (icons?.send ? (
      <Pressable
        onPress={handleSend}
        disabled={!canSend}
        style={({ pressed }) => [
          styles.circleButton,
          { backgroundColor: canSend ? colors.primary : colors.secondary },
          pressed && canSend && styles.buttonPressed,
        ]}
        testID={`${testID}-send-button`}
        accessibilityRole="button"
        accessibilityLabel="Send message"
        accessibilityState={{ disabled: !canSend }}
      >
        {typeof icons.send === "function"
          ? icons.send({
              size: 20,
              color: canSend ? colors.background : colors.iconDefault,
            })
          : icons.send}
      </Pressable>
    ) : (
      <Pressable
        onPress={handleSend}
        disabled={!canSend}
        style={({ pressed }) => [
          styles.circleButton,
          { backgroundColor: canSend ? colors.primary : colors.secondary },
          pressed && canSend && styles.buttonPressed,
        ]}
        testID={`${testID}-send-button`}
        accessibilityRole="button"
        accessibilityLabel="Send message"
        accessibilityState={{ disabled: !canSend }}
      >
        <Ionicons
          name="arrow-up"
          size={20}
          color={canSend ? colors.background : colors.iconDefault}
        />
      </Pressable>
    ));

  const stopButtonElement =
    customStopButton ??
    (icons?.stop ? (
      <Pressable
        onPress={handleStop}
        disabled={!canStop}
        style={({ pressed }) => [
          styles.circleButton,
          { backgroundColor: colors.secondary },
          pressed && canStop && styles.buttonPressed,
        ]}
        testID={`${testID}-stop-button`}
        accessibilityRole="button"
        accessibilityLabel="Stop processing"
        accessibilityState={{ disabled: !canStop }}
      >
        {typeof icons.stop === "function"
          ? icons.stop({ size: 16, color: colors.iconDefault })
          : icons.stop}
      </Pressable>
    ) : (
      <Pressable
        onPress={handleStop}
        disabled={!canStop}
        style={({ pressed }) => [
          styles.circleButton,
          { backgroundColor: colors.secondary },
          pressed && canStop && styles.buttonPressed,
        ]}
        testID={`${testID}-stop-button`}
        accessibilityRole="button"
        accessibilityLabel="Stop processing"
        accessibilityState={{ disabled: !canStop }}
      >
        <Ionicons name="stop" size={16} color={colors.iconDefault} />
      </Pressable>
    ));

  const attachmentPreviewElement =
    uploader.attachments.length > 0 ? (
      <AttachmentPreview
        attachments={uploader.attachments}
        onRemove={handleRemoveAttachment}
        onRetry={uploader.retry}
        colors={colors}
        testID={`${testID}-attachment-preview`}
      />
    ) : null;

  // ========================================================================
  // Render with children function
  // ========================================================================

  if (children) {
    const childProps: AjoraChatInputChildrenArgs = {
      textInput: textInputElement,
      sendButton: sendButtonElement,
      stopButton: stopButtonElement,
      startTranscribeButton: micButtonElement,
      audioRecorder,
      agentSelector: agentSelectorElement,
      addButton: addButtonElement,
      settingsButton: settingsButtonElement,
      attachmentPreview: attachmentPreviewElement,
      mode,
      isRunning,
      value: resolvedValue,
      canSend,
      canStop,
      colors,
      attachments: uploader.attachments,
    };

    return <>{children(childProps)}</>;
  }

  // ========================================================================
  // Default Render (Gemini-inspired layout)
  // ========================================================================

  return (
    <>
      <Animated.View
        style={[computedStyles.container, { opacity: fadeAnim }]}
        testID={testID}
        accessibilityRole="none"
        accessibilityLabel="Chat input area"
      >
        {/* Children keep their positions in both shapes: a remounted text
            input would lose the focus. */}
        <Animated.View
          style={[
            computedStyles.inputWrapper,
            isCompact && styles.inputWrapperCompact,
            { opacity: shapeAnim },
          ]}
        >
          {/* Attachment Previews */}
          {uploader.attachments.length > 0 && (
            <AttachmentPreview
              attachments={uploader.attachments}
              onRemove={handleRemoveAttachment}
              onRetry={uploader.retry}
              colors={colors}
              testID={`${testID}-attachment-preview`}
            />
          )}

          {isCompact && showAddButton ? addButtonElement : null}

          {/* Top Row: Text Input */}
          <View style={isCompact ? styles.inputRowCompact : styles.inputRow}>
            {mode === "transcribe" && audioRecorder
              ? audioRecorder
              : textInputElement}
          </View>

          {/* Bottom Row: Toolbar */}
          <View style={isCompact ? styles.bottomRowCompact : styles.bottomRow}>
            {/* Left Side: Add, Settings & Model Selector */}
            <View
              style={[
                computedStyles.toolbarContainer,
                isCompact && styles.toolbarHidden,
              ]}
              pointerEvents={isCompact ? "none" : "auto"}
              accessibilityElementsHidden={isCompact}
              importantForAccessibility={
                isCompact ? "no-hide-descendants" : "auto"
              }
            >
              {!isCompact && showAddButton && addButtonElement}
              {showSettingsButton &&
                agents &&
                agents.length > 0 &&
                settingsButtonElement}
              {showAgentSelector &&
                (models ?? []).length > 0 &&
                agentSelectorElement}
            </View>

            {/* Right Side: Action Buttons */}
            <View style={computedStyles.actionsContainer}>
              {isProcessing ? stopButtonElement : sendButtonElement}
            </View>
          </View>
        </Animated.View>

        {/* Disclaimer Text */}
        {disclaimerPlacement === "input" && (
          <Text style={[styles.disclaimerText, { color: colors.placeholder }]}>
            {labels.chatDisclaimerText}
          </Text>
        )}
      </Animated.View>

      {/* Bottom Sheets */}
      {AttachmentPicker ? (
        <AttachmentPicker
          visible={isAttachmentPickerOpen}
          anchorRef={addButtonRef}
          onClose={() => setIsAttachmentPickerOpen(false)}
          onSelect={(type) => {
            setIsAttachmentPickerOpen(false);
            void handleAttachmentSelect(type);
          }}
        />
      ) : (
        <AttachmentSheet
          ref={attachmentSheetRef}
          onSelect={handleAttachmentSelect}
          options={attachmentOptions}
          testID={`${testID}-attachment-sheet`}
        />
      )}

      <AgentPickerSheet
        ref={agentPickerSheetRef}
        selectedAgentId={selectedAgentId}
        onSelect={handleAgentSelect}
        agents={agents}
        testID={`${testID}-agent-picker-sheet`}
      />

      <ModelsSheet
        ref={modelsSheetRef}
        selectedModelId={resolvedModelId}
        onSelect={handleModelSelect}
        models={models}
        testID={`${testID}-models-sheet`}
      />
    </>
  );
});

// ============================================================================
// Compose Component with Sub-Components
// ============================================================================

type AjoraChatInputType = typeof AjoraChatInputComponent & {
  TextInput: typeof AjoraChatTextInput;
  IconButton: typeof AjoraChatIconButton;
  AgentSelector: typeof AgentSelector;
  AttachmentPreview: typeof AttachmentPreview;
};

export const AjoraChatInput = AjoraChatInputComponent as AjoraChatInputType;

// Attach sub-components
AjoraChatInput.TextInput = AjoraChatTextInput;
AjoraChatInput.IconButton = AjoraChatIconButton;
AjoraChatInput.AgentSelector = AgentSelector;
AjoraChatInput.AttachmentPreview = AttachmentPreview;

// ============================================================================
// Styles
// ============================================================================

const styles = StyleSheet.create({
  container: {
    width: "100%",
  },
  inputWrapper: {
    width: "100%",
    borderRadius: 32,
    paddingHorizontal: INPUT_PADDING_HORIZONTAL,
    paddingTop: 14,
    paddingBottom: 10,
    borderWidth: 1.5,
  },
  inputRow: {
    width: "100%",
  },
  inputWrapperCompact: {
    flexDirection: "row",
    alignItems: "center",
    paddingTop: 6,
    paddingBottom: 6,
  },
  inputRowCompact: {
    flex: 1,
    minWidth: 0,
  },
  bottomRowCompact: {
    marginLeft: 8,
  },
  // Hidden instead of removed: custom buttons may hold state. Not with
  // `display: "none"`, which React Native 0.81 crashes on when it lays out the
  // composer again.
  toolbarHidden: {
    position: "absolute",
    opacity: 0,
  },
  textInput: {
    width: "100%",
    fontSize: 16,
    lineHeight: LINE_HEIGHT,
    paddingTop: 10,
    paddingBottom: 10,
    paddingHorizontal: 0,
  },
  bottomRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 8,
    width: "100%",
  },
  toolbarContainer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-start",
    gap: 4,
    flexShrink: 1,
    flexGrow: 1,
    minWidth: 0,
    marginRight: 8,
  },
  centerContainer: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  actionsContainer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 8,
    flexShrink: 0,
    flexGrow: 0,
  },
  iconButton: {
    width: BUTTON_SIZE,
    height: BUTTON_SIZE,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: BUTTON_SIZE / 2,
  },
  circleButton: {
    width: BUTTON_SIZE,
    height: BUTTON_SIZE,
    borderRadius: BUTTON_SIZE / 2,
    alignItems: "center",
    justifyContent: "center",
  },
  buttonPressed: {
    opacity: 0.7,
    transform: [{ scale: 0.95 }],
  },
  buttonDisabled: {
    opacity: 0.5,
  },
  agentSelector: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
    borderWidth: 1,
    gap: 6,
  },
  agentSelectorIcon: {
    marginRight: 2,
  },
  agentSelectorText: {
    fontSize: 14,
    fontWeight: "500",
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.5)",
    justifyContent: "center",
    alignItems: "center",
    padding: 24,
  },
  modalContent: {
    width: "100%",
    maxWidth: 320,
    borderRadius: 16,
    padding: 16,
    ...Platform.select({
      ios: {
        shadowColor: "#000",
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.25,
        shadowRadius: 12,
      },
      android: {
        elevation: 8,
      },
    }),
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: "600",
    marginBottom: 16,
    textAlign: "center",
  },
  modalOption: {
    flexDirection: "row",
    alignItems: "center",
    padding: 14,
    borderRadius: 12,
    marginBottom: 8,
  },
  modalOptionIcon: {
    marginRight: 12,
  },
  modalOptionText: {
    flex: 1,
  },
  modalOptionLabel: {
    fontSize: 16,
    fontWeight: "500",
  },
  modalOptionDescription: {
    fontSize: 13,
    marginTop: 2,
  },
  disclaimerText: {
    fontSize: 12,
    marginTop: 8,
    textAlign: "center",
    opacity: 0.7,
    paddingHorizontal: 16,
  },
});

// ============================================================================
// Default Export
// ============================================================================

export default AjoraChatInput;
