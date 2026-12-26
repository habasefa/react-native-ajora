export {
  default as AjoraChatInput,
  AjoraChatInput as AjoraChatInputComponent,
  type AjoraChatInputProps,
  type AjoraChatInputMode,
  type AjoraChatInputIcon,
  type AttachmentPickerProps,
  type AjoraChatInputTheme,
  type AjoraChatInputRef,
  type AjoraChatInputChildrenArgs,
  type AjoraChatTextInputProps,
  type AjoraChatIconButtonProps,
  type AgentSelectorProps,
  type AgentTypeOption,
  type AttachmentPreviewItem,
} from "./AjoraChatInput";

export {
  AjoraMentionSuggestions,
  type MentionSuggestion,
  type AjoraMentionSuggestionsProps,
  type AjoraMentionSuggestionsTheme,
} from "./AjoraMentionSuggestions";

// Re-export sheet components and types
export {
  AttachmentSheet,
  AgentPickerSheet,
  ModelsSheet,
  type AttachmentSheetProps,
  type AttachmentOption,
  type AttachmentType,
  type AgentPickerSheetProps,
  type AgentOption,
  type ModelsSheetProps,
  type ModelOption,
} from "../sheets";

export {
  default as AjoraChatAssistantMessage,
  type AjoraChatAssistantMessageProps,
} from "./AjoraChatAssistantMessage";

export {
  default as AjoraChatUserMessage,
  type AjoraChatUserMessageProps,
} from "./AjoraChatUserMessage";

export {
  MessageAttachments,
  type MessageAttachmentsProps,
} from "./MessageAttachments";

export {
  default as AjoraChatSuggestionPill,
  type AjoraChatSuggestionPillProps,
} from "./AjoraChatSuggestionPill";

export {
  default as AjoraChatSuggestionView,
  type AjoraChatSuggestionViewProps,
} from "./AjoraChatSuggestionView";

export {
  default as AjoraChatSuggestionShimmer,
  type AjoraChatSuggestionShimmerProps,
} from "./AjoraChatSuggestionShimmer";

export {
  default as AjoraChatMessageView,
  type AjoraChatMessageViewProps,
} from "./AjoraChatMessageView";

export {
  default as AjoraChatThinkingIndicator,
  type AjoraChatThinkingIndicatorProps,
} from "./AjoraChatThinkingIndicator";

export {
  default as AjoraChatToolCallsView,
  type AjoraChatToolCallsViewProps,
} from "./AjoraChatToolCallsView";

export {
  default as AjoraChatThoughtsBubble,
  formatThoughtsDuration,
  type AjoraChatThoughtsBubbleProps,
  type AjoraChatThoughtsBubbleColors,
} from "./AjoraChatThoughtsBubble";

export {
  default as AjoraChatView,
  type AjoraChatViewProps,
} from "./AjoraChatView";

export {
  AjoraChatScrollView,
  AjoraChatScrollToBottomButton,
  type AjoraChatScrollViewProps,
  type AjoraChatScrollToBottomButtonProps,
} from "./AjoraChatScrollView";

export { AjoraChat, type AjoraChatProps } from "./AjoraChat";

export {
  default as AjoraChatToggleButton,
  type AjoraChatToggleButtonProps,
} from "./AjoraChatToggleButton";

export {
  AjoraSidebarView,
  type AjoraSidebarViewProps,
} from "./AjoraSidebarView";

export { AjoraPopupView, type AjoraPopupViewProps } from "./AjoraPopupView";

export {
  AjoraModalHeader,
  type AjoraModalHeaderProps,
} from "./AjoraModalHeader";

export { AjoraSidebar, type AjoraSidebarProps } from "./AjoraSidebar";

export { AjoraPopup, type AjoraPopupProps } from "./AjoraPopup";

export { WildcardToolCallRender } from "./WildcardToolCallRender";

// Chat Empty State
export {
  AjoraChatEmptyState,
  type AjoraChatEmptyStateProps,
  type AjoraChatEmptyStateColors,
  type AjoraChatEmptyStateIconProps,
  type AjoraChatEmptyStateTitleProps,
  type AjoraChatEmptyStateSubtitleProps,
  type AjoraChatEmptyStateSuggestionProps,
  type AjoraChatEmptyStateSuggestionsProps,
} from "./AjoraChatEmptyState";

// Re-export core types for convenience
export type { Suggestion, IconFamily, IconName } from "../../../core";

// Chat Loading State
export {
  AjoraChatLoadingState,
  type AjoraChatLoadingStateProps,
  type AjoraChatLoadingStateType,
  type AjoraChatLoadingStateTheme,
  type AjoraChatLoadingStateDotsProps,
  type AjoraChatLoadingStateTextProps,
} from "./AjoraChatLoadingState";

export {
  default as AjoraChatErrorMessage,
  type AjoraChatErrorMessageProps,
  type AjoraChatRunOutcome,
} from "./AjoraChatErrorMessage";

export type {
  AjoraErrorDescription,
  DescribeError,
} from "../../lib/describe-error";
