import React, {
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AccessibilityInfo,
  Keyboard,
  Linking,
  NativeSyntheticEvent,
  Pressable,
  StyleSheet,
  Text,
  TextInput as RNTextInput,
  TextInputSubmitEditingEventData,
  View,
} from "react-native";
import { BottomSheetModal } from "@gorhom/bottom-sheet";
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import Ionicons from "@react-native-vector-icons/ionicons/static";
import {
  useAjoraChatConfiguration,
  AjoraChatDefaultLabels,
} from "../../providers/AjoraChatConfigurationProvider";
import { useAjoraTheme } from "../../providers/AjoraThemeProvider";
import { useAjora } from "../../providers/AjoraProvider";
import { useAttachmentUploader } from "../../hooks/use-attachment-uploader";
import { handleAttachmentSelection } from "../../lib/fileSystem";
import {
  AttachmentSheet,
  type AttachmentType,
} from "../sheets/AttachmentSheet";
import { AgentPickerSheet, type AgentOption } from "../sheets/AgentPickerSheet";
import { ModelsSheet, type ModelOption } from "../sheets/ModelsSheet";
import { ComposerFooterContext } from "./chat-layout";
import { AgentSelector } from "./input/AgentSelector";
import { AttachmentPreview } from "./input/AttachmentPreview";
import { ComposerNotice, describeRejections } from "./input/ComposerNotice";
import {
  AjoraChatIconButton,
  BUTTON_SIZE,
  ICON_SIZE,
} from "./input/IconButton";
import { AjoraChatTextInput, LINE_HEIGHT } from "./input/TextInput";
import type {
  AjoraChatInputChildrenArgs,
  AjoraChatInputColors,
  AjoraChatInputIcon,
  AjoraChatInputProps,
  AjoraChatInputRef,
} from "./input/types";

export type * from "./input/types";
export type { AgentSelectorProps } from "./input/AgentSelector";
export type { AjoraChatIconButtonProps } from "./input/IconButton";
export type { AjoraChatTextInputProps } from "./input/TextInput";

// ============================================================================
// Constants
// ============================================================================

const INPUT_MIN_HEIGHT = 42;
const INPUT_MAX_HEIGHT = 120;
const INPUT_PADDING_HORIZONTAL = 14;
const DISCLAIMER_MARGIN = 8;
const MODEL_NAME_MAX_CHARS = 18;

const truncateModelName = (name: string): string =>
  name.length > MODEL_NAME_MAX_CHARS
    ? `${name.slice(0, MODEL_NAME_MAX_CHARS).trimEnd()}…`
    : name;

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
    attachmentDraft,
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
  const shapeOpacity = useSharedValue(1);
  const shapeStyle = useAnimatedStyle(() => ({ opacity: shapeOpacity.value }));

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

  // Colors based on theme - priority: local theme prop > global theme > defaults
  const colors = useMemo(() => {
    // Map global theme colors to input color format
    const defaultColors = {
      background: globalTheme.colors.background,
      inputBackground: globalTheme.colors.inputBackground, // Or surface if preferred
      text: globalTheme.colors.text,
      placeholder: globalTheme.colors.placeholder, // Ensure placeholder defined in global map
      primary: globalTheme.colors.primary,
      onPrimary: globalTheme.colors.onPrimary,
      secondary: globalTheme.colors.itemSelected,
      accent: globalTheme.colors.primaryVariant,
      iconDefault: globalTheme.colors.iconDefault,
      iconActive: globalTheme.colors.iconActive,
      border: globalTheme.colors.border,
      error: globalTheme.colors.error,
    };

    return { ...defaultColors, ...theme?.colors } as AjoraChatInputColors;
  }, [globalTheme, theme?.colors]);

  // ========================================================================
  // Attachment Uploader
  // ========================================================================

  const {
    uploadAttachment,
    attachmentLimits,
    attachmentsEnabled,
  } = useAjora();

  const reportFooterHeight = useContext(ComposerFooterContext);
  const hasFooter = disclaimerPlacement === "input";
  useEffect(() => {
    if (!hasFooter) reportFooterHeight?.(0);
  }, [hasFooter, reportFooterHeight]);

  const uploader = useAttachmentUploader({
    uploadAttachment,
    limits: attachmentLimits,
    draft: attachmentDraft,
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

  // Android's back button closes the keyboard and leaves the input focused.
  useEffect(() => {
    if (!compactWhenIdle) return undefined;
    const subscription = Keyboard.addListener("keyboardDidHide", () =>
      inputRef.current?.blur(),
    );
    return () => subscription.remove();
  }, [compactWhenIdle]);

  // Fades instead of animating the layout, which would run during streaming.
  // Runs on Reanimated: a render in the middle of a native-driven `Animated`
  // fade can leave the composer half transparent.
  const wasCompactRef = useRef(isCompact);
  useEffect(() => {
    if (wasCompactRef.current === isCompact) return;
    wasCompactRef.current = isCompact;
    if (isReducedMotion) return;
    shapeOpacity.value = 0.5;
    shapeOpacity.value = withTiming(1, { duration: 180 });
  }, [isCompact, isReducedMotion, shapeOpacity]);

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
    setNotice(null);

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
    // Makes room for the answer.
    Keyboard.dismiss();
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
      // The next message can be written while the answer arrives, but Return must
      // not stop it.
      if (!isProcessing) handleSend();
    },
    [isProcessing, handleSend],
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
    if (onSettingsPress) onSettingsPress();
    else agentPickerSheetRef.current?.present();
  }, [onSettingsPress]);

  const handleOpenModelsSheet = useCallback(() => {
    Keyboard.dismiss();
    modelsSheetRef.current?.present();
  }, []);

  const [notice, setNotice] = useState<{
    text: string;
    opensSettings?: boolean;
  } | null>(null);
  const dismissNotice = useCallback(() => setNotice(null), []);

  const handleAttachmentSelect = useCallback(
    async (type: AttachmentType) => {
      onAttachmentSelect?.(type);
      attachmentSheetRef.current?.close();
      setNotice(null);

      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const result = await handleAttachmentSelection(type as any);

        if (!result.success) {
          if (result.deniedPermission) {
            setNotice({
              text:
                result.deniedPermission === "camera"
                  ? labels.attachmentCameraDenied
                  : labels.attachmentPhotosDenied,
              opensSettings: true,
            });
          } else if (!result.isDismissed) {
            console.warn("Attachment selection failed:", result.error);
            setNotice({ text: labels.attachmentSelectionError });
          }
          return;
        }

        const files =
          result.attachments ??
          (result.attachment ? [result.attachment] : []);
        if (files.length === 0) return;

        const { rejected } = uploader.add(files);
        if (rejected.length > 0) {
          if (onAttachmentRejected) onAttachmentRejected(rejected);
          else setNotice({ text: describeRejections(rejected, labels) });
        }
      } catch (error) {
        console.warn("Attachment selection failed:", error);
        setNotice({ text: labels.attachmentSelectionError });
      }
    },
    [onAttachmentSelect, onAttachmentRejected, uploader, labels],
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

  const customIcon = (
    icon: AjoraChatInputIcon,
    size: number,
    color: string,
  ): React.ReactNode =>
    typeof icon === "function" ? icon({ size, color }) : icon;

  const addButtonElement = attachmentsEnabled ? (
    <View ref={addButtonRef} collapsable={false}>
      <AjoraChatIconButton
        onPress={handleOpenAttachmentSheet}
        icon="add"
        color={colors.iconDefault}
        activeColor={colors.iconActive}
        testID={`${testID}-add-button`}
        accessibilityLabel="Add attachment"
      >
        {customIcon(icons?.attachment, ICON_SIZE, colors.iconDefault)}
      </AjoraChatIconButton>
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
    >
      {customIcon(icons?.settings, ICON_SIZE, colors.iconDefault)}
    </AjoraChatIconButton>
  );

  const agentSelectorElement = (
    <Pressable
      onPress={handleOpenModelsSheet}
      hitSlop={4}
      style={({ pressed }) => [
        styles.agentSelector,
        pressed && styles.buttonPressed,
      ]}
      testID={`${testID}-agent-selector`}
      accessibilityRole="button"
      accessibilityLabel={`Selected model: ${selectedModel?.name ?? "Select model"}`}
      accessibilityHint="Tap to select AI model"
    >
      {customIcon(icons?.model, 14, colors.iconActive)}
      <Text
        style={[styles.agentSelectorText, { color: colors.iconDefault }]}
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
    >
      {customIcon(icons?.microphone, ICON_SIZE, colors.iconDefault)}
    </AjoraChatIconButton>
  );

  const sendIconColor = canSend ? colors.onPrimary : colors.iconDefault;
  const sendButtonElement = customSendButton ?? (
    <Pressable
      onPress={handleSend}
      disabled={!canSend}
      hitSlop={4}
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
      {customIcon(icons?.send, 20, sendIconColor) ?? (
        <Ionicons name="arrow-up" size={20} color={sendIconColor} />
      )}
    </Pressable>
  );

  const stopButtonElement = customStopButton ?? (
    <Pressable
      onPress={handleStop}
      disabled={!canStop}
      hitSlop={4}
      style={({ pressed }) => [
        styles.circleButton,
        { backgroundColor: colors.text },
        pressed && canStop && styles.buttonPressed,
      ]}
      testID={`${testID}-stop-button`}
      accessibilityRole="button"
      accessibilityLabel="Stop processing"
      accessibilityState={{ disabled: !canStop }}
    >
      {customIcon(icons?.stop, 14, colors.background) ?? (
        <Ionicons name="stop" size={14} color={colors.background} />
      )}
    </Pressable>
  );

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
  // Default Render
  // ========================================================================

  return (
    <>
      <View
        style={computedStyles.container}
        testID={testID}
        accessibilityRole="none"
        accessibilityLabel="Chat input area"
      >
        {notice ? (
          <ComposerNotice
            text={notice.text}
            action={
              notice.opensSettings
                ? {
                    label: labels.openSettings,
                    onPress: () => void Linking.openSettings(),
                  }
                : undefined
            }
            onDismiss={dismissNotice}
            dismissLabel={labels.errorDismiss}
          />
        ) : null}
        {/* Children keep their positions in both shapes: a remounted text
            input would lose the focus. */}
        <Animated.View
          style={[
            computedStyles.inputWrapper,
            isCompact && styles.inputWrapperCompact,
            shapeStyle,
          ]}
        >
          {/* Attachment Previews */}
          {attachmentPreviewElement}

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
        {hasFooter && (
          <Text
            style={[styles.disclaimerText, { color: colors.placeholder }]}
            onLayout={({ nativeEvent }) =>
              reportFooterHeight?.(
                nativeEvent.layout.height + DISCLAIMER_MARGIN,
              )
            }
          >
            {labels.chatDisclaimerText}
          </Text>
        )}
      </View>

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
    borderRadius: 24,
    paddingHorizontal: INPUT_PADDING_HORIZONTAL,
    paddingTop: 12,
    paddingBottom: 10,
    borderWidth: StyleSheet.hairlineWidth,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 12,
    elevation: 2,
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
  actionsContainer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 8,
    flexShrink: 0,
    flexGrow: 0,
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
  agentSelector: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: BUTTON_SIZE,
    paddingHorizontal: 8,
    gap: 4,
  },
  agentSelectorText: {
    fontSize: 14,
    fontWeight: "500",
  },
  disclaimerText: {
    fontSize: 12,
    marginTop: DISCLAIMER_MARGIN,
    textAlign: "center",
    paddingHorizontal: 16,
  },
});

// ============================================================================
// Default Export
// ============================================================================

export default AjoraChatInput;
