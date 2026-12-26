# Error handling

Every failure reaches your app as an `AjoraError`, once. The chat shows users a
short text in plain language and offers "Try again" where that can help.

## Report errors

`onError` on the provider receives every failure, including ones that the chat
shows no message for, such as failed suggestions:

```tsx
<AjoraProvider
  runtimeUrl={runtimeUrl}
  onError={({ error, code, context }) => {
    Sentry.captureException(error, {
      tags: { code, kind: error.kind },
      extra: context,
    });
  }}
>
  {children}
</AjoraProvider>
```

`code` is an `AjoraCoreErrorCode` and names the operation that failed.
`error.kind` says what went wrong. To react only to failed messages, use
`onSendError` on the chat.

`storage_failed` means that drafts could not be read or written. The chat goes on
without them.

A run that the user stops is not a failure and is not reported.

## `AjoraError`

| Field          | Meaning                                                         |
| -------------- | --------------------------------------------------------------- |
| `kind`         | What went wrong; see the table below                            |
| `message`      | For developers. Can hold server internals, so do not display it |
| `userMessage`  | Text that the server wrote for the user                         |
| `isRetryable`  | Whether the same request can succeed later                      |
| `retryAfterMs` | How long the server asked to wait                               |
| `status`       | HTTP status, when there was a response                          |
| `code`         | The server's own code, such as `"overloaded_error"`             |
| `requestId`    | The server's ID for the request                                 |
| `details`      | Anything else that helps to debug, such as the response body    |
| `cause`        | The original error                                              |

| `kind`            | Cause                                                  |
| ----------------- | ------------------------------------------------------ |
| `network`         | The server could not be reached                        |
| `timeout`         | The server did not answer in time                      |
| `interrupted`     | The connection broke while an answer was arriving      |
| `unauthorized`    | Not signed in, or the session has expired              |
| `forbidden`       | Signed in, but not allowed                             |
| `not_found`       | The agent, thread, or route does not exist             |
| `rate_limit`      | Too many requests                                      |
| `too_large`       | The request, a file, or the conversation is too long   |
| `invalid_request` | The server refused the request as it is                |
| `overloaded`      | The server or the model is temporarily out of capacity |
| `server`          | Any other server error                                 |
| `agent`           | The agent ended its run with an error                  |
| `protocol`        | The server's answer is not valid AG-UI                 |
| `configuration`   | The library is set up incorrectly                      |
| `aborted`         | Stopped on purpose                                     |
| `unknown`         | None of these                                          |

Check an unknown value with `AjoraError.is(value)`, which also works when a
bundle contains two copies of the package. `AjoraError.from(value)` turns
anything that was thrown into an `AjoraError`.

## Change what users see

Change the wording through `labels`: `errorNetwork`, `errorUnauthorized`,
`errorRetry`, and the other `error*` keys.

Use `describeError` when the text or the button depends on the error:

```tsx
<AjoraChat
  describeError={(error) =>
    error.kind === "unauthorized"
      ? {
          message: "Sign in to continue this chat.",
          action: { label: "Sign in", onPress: openSignIn },
        }
      : undefined
  }
/>
```

Return `undefined`, or leave fields out, to keep the default. To replace the
whole component, use the `errorMessage` slot. It receives `error`, `onRetry`,
`variant`, `title`, `prefix`, and `outcome`. The outcome says what the failed
request left in the chat: `not-sent`, `no-answer`, `partial-answer`, or
`answer-kept` after regenerating never started. To change only a part, render
`AjoraChatErrorMessage` in the slot and pass it your own props, such as `icon`:

```tsx
<AjoraChat
  errorMessage={(props) => (
    <AjoraChatErrorMessage
      {...props}
      icon={props.variant === "page" ? <Logo size={48} /> : undefined}
    />
  )}
/>
```

## What the chat does

- **The run never started.** The text and uploaded attachments return to the
  composer, and sending again is the retry.
- **The run started and failed.** The message stays, and "Try again" replaces the
  unfinished answer. Completed tool calls stay.
- **The connection broke during an answer.** The library joins the answer again
  and goes on where it stopped, with pauses of up to 5 seconds between attempts
  and at once when the app comes back to the screen. If the answer was finished
  meanwhile, it comes from the history. The agent is never asked twice. The chat
  shows "Reconnecting…", and `useIsReconnecting()` tells your own interface.
  After about a minute and a half without success, the error `interrupted` shows.
  "Try again" then fetches the answer that the server may have finished, and asks
  again only if there is none.
- **The server asked to wait.** The button counts down until `retryAfterMs` has
  passed.
- **Trying again cannot help**, as for a file that is too large. There is no
  button.
- **A renderer throws.** Only that part of the message is replaced by a short
  text. The error is reported with the code `render_failed`.
- **A file is refused.** The composer says why. Pass `onAttachmentRejected` to
  show it yourself.

Failed reads, such as history, are repeated by the library with growing pauses.
Requests that change something are never repeated without the user.

## Send useful errors from your server

- Use the matching HTTP status, and `Retry-After` with 429 and 503.
- End a failed run with a `RUN_ERROR` event. A stream that just ends counts as
  interrupted.
- Put text for users in `userMessage`: in the JSON body of an error response, or in
  `rawEvent` of a `RUN_ERROR` event. Everything else is treated as internal and is
  not displayed.
