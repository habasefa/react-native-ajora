import type {
  AttachmentDraft,
  AttachmentRejection,
} from "../../../hooks/use-attachment-uploader";
import type React from "react";
import type { StyleProp, TextStyle, View, ViewStyle } from "react-native";
import type { IoniconsIconName } from "@react-native-vector-icons/ionicons/static";
import type { FileAttachment } from "../../../lib/fileSystem";
import type { AgentOption } from "../../sheets/AgentPickerSheet";
import type {
  AttachmentOption,
  AttachmentType,
} from "../../sheets/AttachmentSheet";
import type { ModelOption } from "../../sheets/ModelsSheet";
import type {
  AjoraMentionSuggestionsProps,
  MentionSuggestion,
} from "../AjoraMentionSuggestions";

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
    /** Icon on `primary` */
    onPrimary?: string;
    secondary?: string;
    accent?: string;
    iconDefault?: string;
    iconActive?: string;
    border?: string;
    error?: string;
  };
}

export type AjoraChatInputIcon =
  | React.ReactNode
  | ((props: { size: number; color: string }) => React.ReactNode);

export type AjoraChatInputColors = Required<
  NonNullable<AjoraChatInputTheme["colors"]>
>;

export interface AjoraChatInputProps {
  /** Current input mode */
  mode?: AjoraChatInputMode;
  /** Whether auto-focus is enabled */
  autoFocus?: boolean;
  /** Shrink to a single row while the composer is empty and not focused. Has no
   *  effect with a custom `textInput`. */
  compactWhenIdle?: boolean;
  /** `"input"` keeps the disclaimer under the composer and `"above"` just above
   *  it, once there are messages. `"list"` shows it after a finished answer,
   *  where it scrolls with the conversation. */
  disclaimerPlacement?: "input" | "above" | "list";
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
  /** Attachments that are kept outside of the composer, for each thread. */
  attachmentDraft?: AttachmentDraft;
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
  /** Name to insert after the "@", if it is not `suggestion.name`. */
  getMentionPlainString?: (suggestion: MentionSuggestion) => string;
  /** ID to send with the mention, if it is not `suggestion.id`. */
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
  /**
   * Called when attachments are refused because of their size, type or number.
   * The composer then leaves telling the user to you.
   */
  onAttachmentRejected?: (rejections: AttachmentRejection[]) => void;

  /** Replacements for single icons. The buttons around them stay. */
  icons?: {
    send?: AjoraChatInputIcon;
    stop?: AjoraChatInputIcon;
    /** Icon of the button that adds an attachment. */
    attachment?: AjoraChatInputIcon;
    /** Icon shown before the name of the selected model. */
    model?: AjoraChatInputIcon;
    settings?: AjoraChatInputIcon;
    /** Icon of the voice button that `children` receives. */
    microphone?: AjoraChatInputIcon;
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
  colors: AjoraChatInputColors;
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

