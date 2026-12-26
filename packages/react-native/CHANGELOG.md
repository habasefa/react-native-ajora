# Changelog

All notable changes to `@ajora/react-native` will be documented here. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the
project follows semantic versioning where practical during the pre-1.0 period.

## [Unreleased]

## [0.3.0] - 2026-12-27

### Upgrading

- The library is built on AG-UI 1.x. An app that has `@ag-ui/client` or
  `@ag-ui/core` in its own dependencies needs `^1.0.8` of them, unless it only
  needs their types: `AbstractAgent`, `AgentSubscriber`, `Message` and the other
  message types can now be imported from `@ajora/react-native`.
- What an agent thinks is a message of its own in `agent.messages`, with the
  role `reasoning`. The chat still shows it with the answer that follows.
- Files are sent as `image`, `audio`, `video` or `document` parts instead of
  `binary`. `@ajora/server` takes both. Other servers have to understand AG-UI
  1.x. An app that builds messages itself has to use the new parts.
- `ThinkingBlock.startedAt` can be missing.
- `useAgent` redraws a component at most 30 times per second while an answer
  arrives, and no longer vibrates with it; `AjoraChat` does that. An own chat
  can call `impactLight` of `useAjoraHaptics` when its messages change.

### Added

- `safeAreaEdges={["top", "bottom"]}` lets a chat that fills the screen continue
  behind the system bars. Use it instead of a `SafeAreaView`.
- A custom `errorMessage` receives `outcome`: whether the message was not sent,
  has no answer, has a part of one, or kept its earlier answer.
- `disclaimerPlacement="above"` keeps the disclaimer just above the composer.
- An answer goes on by itself after the connection breaks, from the character
  where it stopped, and nothing is asked twice. If it was finished meanwhile, it
  comes from the history. Until then the chat shows "Reconnecting…"; the label is
  `chatLoadingReconnecting`. An own interface can use `useIsReconnecting`. Needs
  `@ajora/server`, or a server with the same `connect` route.
- `AjoraProvider` accepts `storage`, for example AsyncStorage. Drafts, with their
  attachments, then survive closing the app. A message that had not reached the
  server returns to the composer. See "Keep drafts when the app is closed" in
  `docs/core-concepts.md`.
- A `useHumanInTheLoop` request that was open when the app was closed can still
  be answered. Before, its card stayed without buttons. A frontend tool that only
  waits for the user can do the same with `waitsForUser`.
- `useAgentMessages` returns the messages for an own chat screen: text appears at
  an even pace, and messages stay the same objects until they change.
- A connection that died without an error, for example after a change of
  networks, is noticed after 40 seconds, if the server sends heartbeats.

### Fixed

- Stopping an answer without a connection stops the agent once the connection is
  back. Before, only the chat stopped, and the agent went on.
- What an agent waits for, such as an approval, is in `agent.pendingInterrupts`
  again after a restart.
- Attachments stay in the thread where they were added. Before, they followed the
  user into the next thread.
- Opening a thread no longer runs a frontend tool that was still open when the
  app was closed. It could do its work twice.
- When regenerating does not reach the server, the earlier answer comes back.
  Before, it was gone until the chat was opened again.
- An answer goes on within seconds after the app was in the background. Phones
  cut the connection there without an error, and noticing that took up to 40
  seconds.
- An error without a waiting time no longer shows "Try again in 1s" at times.
- Opening the keyboard no longer moves a short answer or a short conversation
  off the screen: the keyboard covers the empty space below it first.
- What the agent thought stays with its answer. Before, it was gone when the
  answer was finished, until the chat was opened again.
- The thoughts and buttons of an answer stay when the next question is sent. An
  own `assistantMessage` now gets `isRunning` only for the answer in progress.
- An answer that the server sends again after a lost connection is drawn at once
  instead of token by token.

### Changed

- The thinking indicator is hidden while text arrives. It shows before the first
  word, and again when the text stands still for a second.
- Streaming an answer takes less than half the processor time, most of all in
  long chats. The chat redraws at most 30 times per second instead of for every
  token, and less often on a phone that is slow to draw, so that typing and
  scrolling stay smooth. Text that arrives in bursts appears evenly.
- With `anchorLatestUserMessage`, regenerating an answer also moves its question
  to the top, and the question stays there after a short answer instead of
  dropping to the end of the list.
- The composer in `AjoraSidebar` keeps clear of the home indicator and the
  navigation bar.

## [0.2.1] - 2026-12-26

### Added

- `AjoraChatErrorMessage` accepts an `icon`, for example your logo.
- `AjoraChat` accepts `isNewThread`: a thread that has no messages yet opens on
  the empty state instead of the loading state. It is the default without a
  `threadId`.

### Changed

- A denied camera or photo permission shows next to the text box, with a button
  to the settings, instead of in a system alert that was always in English.
  `requestCameraPermission` and `requestMediaLibraryPermission` no longer show
  anything themselves; `takePhoto` and `pickImages` return `deniedPermission`.
- With `disclaimerPlacement="list"` the disclaimer is centred and shows only below
  a finished answer, no longer below an error.
- Development builds log each error to the console, with its kind, status and
  request ID. This replaces "Details" in the error message and the label
  `errorDetails`.

### Fixed

- Text that an agent writes before a tool call no longer disappears when it
  calls another tool after the result.
- The spinner of an uploading attachment covers its preview again on React Native
  0.88, which removed `StyleSheet.absoluteFillObject`.
- TypeScript accepts your own component for every slot; `emptyState` and some
  others required a cast.
- The composer no longer stays half transparent after it loses and regains focus.
- The full-screen error stays in view while the keyboard is open.
- Opening an existing thread no longer flashes the empty state while the runtime
  connects, and `useHistory().isLoading` is true from the first render.
- An opened thread appears at its last message instead of jumping there, and the
  scroll-to-bottom button no longer flashes meanwhile.

## [0.2.0] - 2026-12-25

### Moved

- **Breaking:** `react-native-ajora` is now `@ajora/react-native`. Install the new
  package, remove the old one and change the imports. Names that are not listed
  below stay the same. The old package stays on npm at 0.1.11 and gets no more versions.

### Added

- `AjoraError`, the type of every failure that the library reports. `kind` says
  what went wrong; `isRetryable`, `retryAfterMs`, `status` and `requestId` help to
  handle it. See [Error handling](../../docs/error-handling.md).
- `onError` on `AjoraProvider` is called once for each failure.
- `retry` from `useHistory` repeats the load that failed.
- `describeError` on `AjoraChat` changes the text and button of an error.
- Labels for every error text, and for the default tool call card.
- `onPrimary` and `errorBackground` colors and the `reading` font in themes, and
  the presets `claudeDark`, `neutral` and `neutralDark`.
- The composer says why a file was refused, unless the app handles
  `onAttachmentRejected`.
- `anchorLatestUserMessage` on the `scrollView` slot moves each new question to
  the top of the list and leaves room below it for the answer.
- `onScroll`, `onScrollBeginDrag` and `onScrollEndDrag` on the `scrollView` slot
  report scrolling without replacing the list's own handling.
- `AjoraChat` accepts `suggestions` to replace the configured ones, and
  `textSelectable`.
- `titleDescription` in a dynamic suggestions config tells the model what titles
  to write.
- The composer accepts `compactWhenIdle`, `disclaimerPlacement`,
  `settingsButton`, `attachmentOptions`, `attachmentPicker`, and
  `MentionSuggestionsComponent`.
- `inputProps.isRunning` shows the stop button for runs that the app started.
- Text renderers receive `streaming`. Their type is `AjoraTextRenderer`.
- `uploadAttachment` can return a new `mimeType` and `displayName` for files that
  the upload converted.
- `iconFamilies` on `AjoraProvider` makes icon families available to suggestions
  by name.
- `toRunError()` turns a `RUN_ERROR` event into an `Error` with the event's code.

### Changed

- **Breaking:** `useThreads`, `listThreads` and `createThread` call
  `<runtimeUrl>/threads`, the route of `@ajora/server`, with both transports. They
  used to call `/magnus/threads`, and with a single endpoint left out the path of
  `runtimeUrl`.
- **Breaking:** the default theme has a new look: warm colors, one clay accent, a
  serif font for answers, and answers without a bubble. The presets `neutral` and
  `neutralDark` keep the previous colors.
- **Breaking:** errors show a text for users instead of the server's message. A
  server can send its own text as `userMessage`.
- **Breaking:** `FetchHistoryError` is replaced by `AjoraError`. Its `status` is
  undefined, not 0, when there was no response.
- **Breaking:** the `errorMessage` slot receives `error` instead of `message`.
- **Breaking:** each failure is reported once to `onError` subscribers. A failed
  run used to be reported by several codes.
- **Breaking:** `onSettingsPress` replaces opening the agent picker instead of
  being called in addition to it.
- Sending a message closes the keyboard.
- With the keyboard open, an empty chat keeps its title in place and hides its
  suggestions, and the composer sits right above the keyboard.
- "Try again" after a lost connection fetches the answer that the server finished
  before it asks again.
- An answer that failed shows no toolbar and no suggestions.
- Failed reads, such as history, are repeated with growing pauses.
- Loading history shows a skeleton instead of a spinner.
- The default empty state says "Ask me anything".
- `isStreaming` passed to a custom `scrollView` is now true for the whole run,
  not only after the first text of the answer.
- Frontend tools called in a run that ends with `RUN_ERROR` are not executed.
  Their calls get an error result, so that the conversation can continue.
- "Try again" replaces the unfinished text of a failed answer. Completed tool
  calls stay.
- `react-native-gesture-handler` and `react-native-safe-area-context` are
  declared peer dependencies. The installation guide already listed both.
- **Breaking:** only Ionicons is built in. Suggestions with another `iconFamily`
  need that family in `iconFamilies` on `AjoraProvider`; until then they show a
  default icon. The 13 other icon packages are no longer peer dependencies.
- **Breaking:** `iconFamily` on `AjoraChatInput.IconButton` takes the same names,
  instead of `"material"` and `"feather"`.
- `moti`, `expo-linear-gradient`, `react-native-svg` and
  `@expo/react-native-action-sheet` are no longer peer dependencies, and
  `react-dom` no longer has to be installed with them.
- `AjoraChatView` passes the thinking indicator, the scroll button and the error
  message to `children`, as its type always said.
- The license names CopilotKit, from which parts of the code are derived.
- `expo-linking` is no longer a peer dependency.
- Light haptic ticks are limited to one every 100 ms, and use a tick that Android
  phones without fine vibration control can play.
- Display math has the background color of code.
- `expo-haptics` is declared as an optional peer dependency.
- Tests and the source maps of `lib` are no longer part of the published package.

### Removed

- **Breaking:** the `AjoraChatError` type, `DEFAULT_LOADING_STATE_LIGHT_THEME` and
  `DEFAULT_LOADING_STATE_DARK_THEME`.
- 13 dependencies that no code used, among them `ai`, `@google/genai`,
  `@modelcontextprotocol/sdk` and two packages with native code.
- Options that never had an effect: `agentTypes`, `selectedAgentType` and
  `onAgentTypeChange` on `AjoraChatInput`, `icons` on `AttachmentSheet` and
  `modelId` on `useSuggestions`.
- More options that never had an effect. On `AjoraChat`: `onMessageAction`,
  `onSendSuccess`, `onTypingStart`, `onTypingEnd`, `onScrollToTop`,
  `onScrollToBottom`, `onAttachmentAdd` and `onAttachmentRemove`. On
  `AjoraChatView`: `containerStyle`, `messageListStyle`, `inputContainerStyle`,
  `userBubbleStyle`, `assistantBubbleStyle`, `suggestionContainerStyle`,
  `scrollContentStyle`, `Message`, `Bubble`, `Avatar`, `EmptyState`,
  `LoadingState`, `ThinkingIndicator`, `ErrorMessage` and `Suggestion`. On
  `AjoraChatInput`: `darkMode`. The slots do what these promised; see
  [Style overrides](../../docs/chat-ui.md#style-overrides).
- `colorMode` on `AjoraChatSuggestionShimmer`. Use `colors`.

### Fixed

- A stream that ends before its run does counts as an interrupted answer. It used
  to pass as a complete one.
- A chat for an agent that does not exist shows an error instead of crashing the
  app, and a renderer that throws replaces only its own part of a message.
- The error of an answer that the chat rejoined is shown.
- `AjoraSidebar` with a conversation shows its composer. It could be below the
  end of the screen when the sidebar mounted closed.
- Screen readers reach the content of `AjoraSidebar` and of every bottom sheet,
  read the placeholder once, and skip the icon of an empty chat.
- Both tool cards stay when an agent calls a second tool after the first result.
- "Try again" for earlier messages loads those, in the right order.
- Failed suggestions and refused files are reported.
- The user's bubble is as wide as its text, and `copyButton` given to a user
  message is shown.
- The keyboard and the text cursor follow the theme.
- The list keeps up with long answers, and shows their last lines when they end
  or are stopped.
- A failed run's error message scrolls into view instead of staying behind the
  composer.
- Only a drag stops the list from following an answer. Corrections made by the
  list itself no longer do.
- An error that the server reports partway through an answer is shown with "Try
  again" and passed to `onSendError`. The answer used to just end.
- Activity messages render instead of crashing the chat.
- Tools given to the provider's `humanInTheLoop` wait for the person's answer.
  They used to return an empty result at once.
- Stopping a run no longer reports an error to the core's `onError`.
- Switching threads closes the previous request at once, and ends a tool that
  waits for an answer there instead of leaving the composer busy.
- History loads again after a connection that failed at first succeeds, and it
  loads in React's StrictMode.
- Connecting to a runtime that never answers fails after 15 seconds and is
  retried.
- Agent IDs with special characters work with `connectAgent` over REST.
- Copying a user message works from its copy button, and for messages with
  attachments.
- Bottom sheets in `AjoraPopup` respond to gestures on Android.
- Mentions in sent messages show as `@Name`, not as the composer's markup.
- `icons.attachment`, `icons.settings` and `icons.microphone` on the composer
  have an effect.
- `getMentionPlainString` and `getMentionValue` have an effect.
- A component passed as `text` to `AjoraChatLoadingState` renders.
- A `contentContainerStyle` on the `scrollView` slot keeps the space below the last
  message, and an error no longer touches the suggestions under it.
- Text sits in the middle of a user's bubble, not low.
- Screen readers announce "Try again" as a button, without its icon.
- The mention list scrolls when it is long, and responds to touches on Android.
- Sideways drags on tables, code, and formulas no longer move the sidebar's
  sheet.
- The header of `AjoraPopup` stays below the status bar and the camera cutout.
- A jump to the end is repeated when it arrives before Android has laid out the
  new content. A run error could stay partly hidden below the screen.

## [0.1.11] - 2026-12-24

### Added

- Comprehensive getting-started, core concepts, chat UI, hooks and tools,
  theming, API reference, and troubleshooting documentation.
- Contributor Covenant, contribution, security, issue, and pull-request
  guidance for GitHub contributors.
- Failed attachments have a retry control. Its label is `attachmentRetryLabel`.
- `maxFollowUpRuns` on `AjoraProvider` and the core (default 25) limits how often
  an agent runs again automatically after one message. At the limit the run ends
  normally and `onError` reports `FOLLOW_UP_LIMIT_REACHED`.
- Frontend tool handlers receive `{ signal }` as a third argument. It aborts when
  the run is stopped.
- `core.retryRuntimeConnection()` reconnects now; `core.dispose()` stops
  background retries.
- Tool renderers receive the `toolCallId` they are rendered for.

### Changed

- Tool arguments are validated against `parameters`, and the handler receives the
  schema's output, so defaults and transforms apply. A plain `z.object` drops
  undeclared keys; use `.passthrough()` to keep them or `.strict()` to reject
  them.
- Invalid tool arguments no longer reject the run. The handler is not called,
  `onError` reports `TOOL_ARGUMENT_PARSE_FAILED`, and the model gets an error
  naming the fields so that it can correct itself.
- After a stop, a tool handler's return value is discarded and the run does not
  wait for it.
- Refined package metadata and the npm/GitHub landing page for installation,
  compatibility, and discovery.
- Links in messages and file attachments open only for `http`, `https`,
  `mailto`, and `tel`. An app's own `onLinkPress` still receives every link.
- The app reconnects to the runtime when it returns to the foreground.
- Stopping a run is no longer reported as an error in the chat or through
  `onSendError`.

### Deprecated

- The transcription callbacks and toolbar labels, which nothing calls or shows.

### Removed

- `AjoraChatAudioRecorder` and `AjoraChatInput.AudioRecorder`, an unfinished
  placeholder. Pass your own recorder as `audioRecorder`; without one, the text
  input stays visible in `"transcribe"` mode.

### Fixed

- The chat crashed on opening in apps without a `crypto.getRandomValues`
  polyfill. Expo's native generator is used when there is none.
- A new install pulled in AG-UI 1.x, which this version does not support. The
  range is now `^0.0.42`.
- The runtime connection recovers by itself after a failure, with retries from
  1 to 30 seconds apart. Statuses such as 401, 403 and 404 are not retried until
  the headers, URL or transport change.
- Stopping during a frontend tool really stops: no further tool or follow-up run
  starts, and unanswered tool calls get an error result so the next message is
  accepted.
- Reconnecting to a live answer was cut after 15 seconds. The limit now applies
  only until the first event.
- Reconnecting after a stop or timeout failed at once.
- Follow-up runs lost the selected model.
- Tool calls with empty arguments failed the run. They are treated as `{}`.
- Sending with the default REST transport uses `expo/fetch`, like the single
  endpoint, so answers stream in React Native.
- State tracking failed on engines without `structuredClone`.
- The chat crashed in apps without a `BottomSheetModalProvider`. It now brings
  its own when there is none.
- A message that fails before the run starts returns to the composer with its
  attachments instead of being lost, and the error is shown in an empty chat too.
- Regenerating used the model that was selected when the message was rendered.
- Slots and partial props given through `messageView` were ignored.
- `useHumanInTheLoop` supports several pending requests, and no longer hangs the
  run when the user stops it or the component unmounts.
- Retrying a failed upload could do nothing.
- "Open Settings" did nothing on Android.
- The installation guide missed packages that a new app needs.
