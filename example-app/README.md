# Example App

The smallest Expo app that uses `react-native-ajora`: it connects to an agent
runtime and shows the default chat.

## Prerequisites

- Node.js 18+
- Xcode or Android Studio. The app has native modules that Expo Go does not
  include, so it runs as a development build.
- A CopilotKit-compatible runtime with an agent named `default`, using the
  single-endpoint transport

## Setup

1. Install dependencies:

```bash
cd example-app
npm install
```

2. (Optional) Configure the runtime URL in `.env`. The default is
   `http://localhost:3000/api/copilotkit`:

```
EXPO_PUBLIC_RUNTIME_URL=http://192.168.1.20:3000/api/copilotkit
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

`npm install` copies the library from the repository root, as it would be
published (see `.npmrc`). After changing the library, copy it again and restart
Metro with an empty cache:

```bash
npm run update-library
npx expo start --clear
```
