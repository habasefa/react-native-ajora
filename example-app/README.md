# Example App

The smallest Expo app that uses `@ajora/react-native`: it connects to an agent
runtime and shows the default chat.

## Prerequisites

- Node.js 22+
- Xcode or Android Studio. The app has native modules that Expo Go does not
  include, so it runs as a development build.
- A running server with an agent named `default`. Without one, run
  `npm install && npm run demo` in the repository's root folder: it starts the
  [demo agent](../example-server/demo-agent.ts), which needs no model or key. For
  your own, see the [`@ajora/server` guide](../packages/server/README.md).

## Setup

1. Install dependencies:

```bash
cd example-app
npm install
```

2. (Optional) Configure the runtime URL in `.env`. The default is
   `http://localhost:3000/api/ajora`:

```
EXPO_PUBLIC_RUNTIME_URL=http://192.168.1.20:3000/api/ajora
```

On a physical device, use your machine's LAN IP. The Android emulator reaches
your machine at `10.0.2.2`.

3. Build and run the app:

```bash
# iOS
npm run ios

# Android
npm run android
```

## Working on the library

`npm install` copies the library from `packages/react-native`, as it would be
published (see `.npmrc`). After changing the library, copy it again and restart
Metro with an empty cache:

```bash
npm run update-library
npx expo start --clear
```

## Speed test

It opens a chat of 500 messages, has the demo agent write three answers into it,
and shows whether each target was met. Use a release build or `--no-dev`:
development code is several times slower.

```bash
# In the root folder: 100 pieces of text per second
DEMO_PACE=10 npm run demo

# In this folder
EXPO_PUBLIC_SPEED_TEST=1 npx expo start --no-dev --minify --clear
```

| Measure                                 | Target        |
| --------------------------------------- | ------------- |
| Opening the chat, to the first messages | 300 ms        |
| Frames dropped while an answer arrives  | 5 %           |
| Longest time that JavaScript is blocked | 100 ms        |
| Redraws of messages that did not change | 10 per answer |

The results are on the screen and in the log of the device, after `SPEED`.
Repeat a run that missed a target: an emulator sometimes stops drawing for a
moment by itself. What counts in the end is a real, low-cost phone.
