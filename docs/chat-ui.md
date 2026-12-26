# Chat UI

Ajora provides three complete shells and a set of lower-level components:

- `AjoraChat`: a full-screen chat.
- `AjoraPopup`: a modal chat opened by a floating toggle.
- `AjoraSidebar`: a collapsed input bar that opens a bottom sheet.

All three use the same connection, history, suggestions, and tool rendering.

## Full-screen chat

```tsx
<AjoraChat
  agentId="default"
  threadId={activeThreadId}
  labels={{
    chatInputPlaceholder: "Ask about your account...",
    chatDisclaimerText: "AI can make mistakes. Check important information.",
  }}
/>
```

The parent must give the chat a bounded height, such as `flex: 1`.

A chat that fills the screen should also fill the space behind the status bar
and the navigation bar. Name the edges it reaches, and leave out the
`SafeAreaView`, or the space is added twice:

```tsx
<AjoraChat safeAreaEdges={["top", "bottom"]} />
```

Messages then fade out below the status bar. Below a header of your own, use
`["bottom"]`. The color of the status bar's icons belongs to the app: set it with
`StatusBar` to match `colors.background`.

## Floating popup

`AjoraPopup` renders a toggle button and a modal containing the chat. The
default state is open; set `defaultOpen={false}` for a closed launcher:

```tsx
export function SupportRoot() {
  return (
    <View style={{ flex: 1 }}>
      <AppNavigator />
      <AjoraPopup agentId="support" defaultOpen={false} />
    </View>
  );
}
```

The popup should be mounted above the screen that it overlays. Give its
container a full-screen layout when the trigger needs to float over the
entire navigator.

## Sidebar sheet

`AjoraSidebar` shows a collapsed composer bar while closed and expands into a
bottom sheet when pressed. Its resting state is closed; pass `defaultOpen` to
open it immediately.

```tsx
export function AppShell() {
  return (
    <View style={{ flex: 1 }}>
      <MainContent />
      <AjoraSidebar
        agentId="default"
        defaultOpen={false}
        collapsedPlaceholder="Ask Ajora..."
      />
    </View>
  );
}
```

The sidebar uses an absolute overlay and should be a sibling of your content,
not a child of a small, clipped view.

## Common chat props

| Prop                    | Type                           | Purpose                                             |
| ----------------------- | ------------------------------ | --------------------------------------------------- |
| `agentId`               | `string`                       | Selects the runtime agent; defaults to `"default"`  |
| `threadId`              | `string`                       | Selects or creates a conversation                   |
| `modelId`               | `string`                       | Selects the runtime model                           |
| `labels`                | `Partial<AjoraChatLabels>`     | Replaces bundled accessibility and UI copy          |
| `starterSuggestions`    | `Suggestion[]`                 | Shows static suggestions in the empty state         |
| `suggestions`           | `Suggestion[]`                 | Replaces the configured suggestions after an answer |
| `textSelectable`        | `boolean`                      | Allows or prevents selecting message text           |
| `isLoading`             | `boolean`                      | Shows app-owned initialization/loading state        |
| `isModalDefaultOpen`    | `boolean`                      | Sets the initial popup/sidebar state                |
| `inputProps`            | `Partial<AjoraChatInputProps>` | Controls composer text, pickers, and icons          |
| `style`                 | `ViewStyle`                    | Overrides the root chat style                       |
| `textRenderer`          | function                       | Renders both message roles                          |
| `userTextRenderer`      | function                       | Renders only user message text                      |
| `assistantTextRenderer` | function                       | Renders only assistant message text                 |

See the [API reference](api-reference.md) for the complete public prop list.

## Suggestions

Static starter suggestions are useful before an agent has context:

```tsx
import type { Suggestion } from "@ajora/react-native";

const starters: Suggestion[] = [
  {
    id: "billing",
    title: "Billing",
    message: "Help me understand my latest bill",
    icon: "receipt-outline",
    iconFamily: "Ionicons",
  },
  {
    id: "account",
    title: "Account",
    message: "How do I update my profile?",
    icon: "person-outline",
    iconFamily: "Ionicons",
  },
];

<AjoraChat starterSuggestions={starters} />;
```

Ionicons is built in. To use another icon family, install its package and give it
to the provider under the name that you use as `iconFamily`:

```tsx
import MaterialIcons from "@react-native-vector-icons/material-icons";

<AjoraProvider runtimeUrl={runtimeUrl} iconFamilies={{ MaterialIcons }}>
  {children}
</AjoraProvider>;
```

Dynamic suggestions are configured with a hook mounted under the provider:

```tsx
function SupportSuggestions() {
  useConfigureSuggestions({
    instructions:
      "Suggest short next questions for a customer-support conversation.",
    minSuggestions: 1,
    maxSuggestions: 3,
    available: "after-first-message",
  });

  return null;
}
```

The config can be static (`suggestions`) or dynamic (`instructions`). `available`
says when they are asked for, and you can change it at any time:

| `available`              | New chat | After an answer |
| ------------------------ | -------- | --------------- |
| `"always"`               | yes      | yes             |
| `"before-first-message"` | yes      | no              |
| `"after-first-message"`  | no       | yes             |
| `"disabled"`             | no       | no              |

Each dynamic request is a model run, so you may want to let users turn
suggestions after an answer off:

```tsx
useConfigureSuggestions({
  instructions: "Suggest short next questions.",
  available: followUpsEnabled ? "always" : "before-first-message",
});
```

Turning them off also removes the ones on screen and stops a request that is
still running. Scope a config with
`consumerAgentId` when multiple agents are on the same screen. A dynamic config
asks for short button labels as titles; set `titleDescription` to ask for
something else.

If your app has its own suggestions, for example saved with the conversation,
pass them as `suggestions`. An empty array shows none.

## History

`AjoraChat` uses `useHistory` internally. It loads the latest page, exposes
older-message pagination, and prevents stale responses from overwriting a
newer thread selection.

For a custom list, call `useHistory` yourself:

```tsx
function HistoryControls({
  activeThreadId,
}: {
  activeThreadId: string | undefined;
}) {
  const history = useHistory({
    agentId: "default",
    threadId: activeThreadId,
    pageSize: 40,
  });

  return history.hasMore ? (
    <Button
      title={history.isLoadingMore ? "Loading..." : "Load earlier"}
      disabled={history.isLoadingMore}
      onPress={history.loadMore}
    />
  ) : null;
}
```

Do not render and control the same message array from two independent agent
instances. Reuse the `agentId` and `threadId` consistently across chat and
history hooks.

## Composer customization

Use `inputProps` for common controls:

```tsx
<AjoraChat
  inputProps={{
    value: message,
    onChange: setMessage,
    placeholder: "Describe the issue",
    maxLines: 5,
    showAgentSelector: true,
    agents,
    selectedAgentId,
    onAgentSelect: (agent) => setSelectedAgentId(agent.id),
    models,
    selectedModelId,
    onModelSelect: (model) => setSelectedModelId(model.id),
  }}
/>
```

Other options change its shape or replace one part of it:

- `compactWhenIdle` shrinks the composer to one row while it is empty and not
  focused.
- `disclaimerPlacement="list"` shows the disclaimer once, below the latest
  finished answer. `"above"` keeps it just above the composer.
- `attachmentOptions` changes the choices in the attachment sheet.
  `attachmentPicker` replaces the sheet; files chosen through its `onSelect` are
  still checked and uploaded by Ajora.
- `icons` replaces single icons: `send`, `stop`, `attachment`, `model`,
  `settings`, and `microphone`.
- `settingsButton` replaces the settings button and its agent picker.
- `MentionSuggestionsComponent` replaces the list of mention suggestions.
- `isRunning` shows the stop button for a run that your app started itself.

For a fully custom composer, pass the `input` slot. A slot component receives
the normal `AjoraChatInputProps`, including Ajora's send and stop handlers:

```tsx
import {
  AjoraChat,
  AjoraChatInput,
  type AjoraChatInputProps,
} from "@ajora/react-native";

function BrandedComposer(props: AjoraChatInputProps) {
  return (
    <AjoraChatInput
      {...props}
      placeholder="How can the team help?"
      style={{ marginHorizontal: 12 }}
    />
  );
}

export function Screen() {
  return <AjoraChat input={BrandedComposer} />;
}
```

## Slots

The chat view supports component slots for the message list, composer,
suggestions, thinking indicator, empty state, loading state, and error UI.

```tsx
<AjoraChat
  messageView={{ assistantMessage: CustomAssistantMessage }}
  emptyState={WelcomePanel}
  thinkingIndicator={BrandedThinking}
/>
```

Slot values may be:

- a React component with the slot's expected props;
- a partial props object for the default component;
- a string passed as `className` for integrations that support it.

`messageView` takes partial props only: `assistantMessage`, `userMessage`,
`thinkingIndicator`, `errorMessage`, and the text renderers. Each message slot
accepts a component or partial props, such as
`{ assistantMessage: { onThumbsUp } }`. To render every row yourself, use
`chatView`.

Prefer stable component references. Components declared inside render create a
new type on every render and can reset subtree state.

## Message text

Side-specific text renderers make it possible to keep Markdown for assistant
messages while keeping user text plain:

```tsx
<AjoraChat
  userTextRenderer={({ content }) => <Text>{content}</Text>}
  assistantTextRenderer={({ content }) => <CustomMarkdown source={content} />}
/>
```

`assistantTextRenderer` also receives `streaming`, which is true while the answer
is still being written.

Keep renderers pure and memoized. They may be called repeatedly while tokens
stream into the current assistant message.

## Style overrides

Use the [theme](theming-and-customization.md) for your design system. For a single
part, pass a `style` to its slot:

```tsx
<AjoraChat
  style={{ backgroundColor: "#F7F7F5" }}
  scrollView={{ contentContainerStyle: { paddingHorizontal: 8 } }}
  inputProps={{ style: { paddingHorizontal: 8 } }}
  messageView={{
    userMessage: { messageRenderer: { style: { borderRadius: 16 } } },
    assistantMessage: { markdownRenderer: { style: { paddingHorizontal: 8 } } },
  }}
/>
```

## Scrolling

The list follows new and growing content. A drag away from the end stops it, and
dragging back, the scroll-to-bottom button, or a new message starts it again.
Set `autoScroll={false}` to turn following off.

To show each new question at the top with room below it for the answer, set
`anchorLatestUserMessage`. Regenerating an answer does the same. The question
stays there after a short answer, until the next one:

```tsx
<AjoraChat scrollView={{ anchorLatestUserMessage: true }} />
```

The same slot accepts `onScroll`, `onScrollBeginDrag`, and `onScrollEndDrag`,
for example to hide a header.

## Labels and accessibility

Every visible control has a default accessibility label. Override copy through
`labels`:

```tsx
<AjoraChat
  labels={{
    chatToggleOpenLabel: "Open support chat",
    chatToggleCloseLabel: "Close support chat",
    assistantMessageToolbarRegenerateLabel: "Create another response",
    chatLoadingConnecting: "Connecting to support...",
  }}
/>
```

Do not communicate status with color alone. If you replace a control, preserve
its role, label, focus target, and disabled state.

## Errors

The chat catches run failures, shows a short text for users, and calls
`onSendError` with an `AjoraError`. How the user recovers depends on how far the message got:

- If the run never started, the text and uploaded attachments return to the
  composer and the message leaves the transcript. Sending again is the retry.
- If the run had started, or the user has already begun another message, the
  message stays in the transcript and the error offers "Try again". Retrying
  replaces the unfinished answer but keeps completed tool calls.

Read [Error handling](error-handling.md) to report errors, change their text or
button, and send useful errors from your server.
