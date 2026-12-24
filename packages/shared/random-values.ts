/**
 * React Native has no `crypto.getRandomValues`, which `uuid` (used here and by
 * AG-UI) needs. Where it is missing, supply it from Expo's native UUID
 * generator, which is cryptographically secure. Thread ids must not be
 * guessable, so there is no `Math.random` fallback: without Expo's generator
 * the app has to import `react-native-get-random-values`.
 */
function installRandomValues(): void {
  const scope = globalThis as {
    crypto?: { getRandomValues?: unknown };
    expo?: { uuidv4?: () => string };
  };
  const uuidv4 = scope.expo?.uuidv4;
  if (scope.crypto?.getRandomValues || typeof uuidv4 !== "function") return;

  // Bytes 6 and 8 of a v4 UUID hold the version and variant.
  const randomBytes = (): number[] =>
    uuidv4()
      .replace(/-/g, "")
      .match(/../g)!
      .filter((_, index) => index !== 6 && index !== 8)
      .map((hex) => parseInt(hex, 16));

  const getRandomValues = <T extends ArrayBufferView>(array: T): T => {
    const target = new Uint8Array(
      array.buffer,
      array.byteOffset,
      array.byteLength,
    );
    for (let offset = 0; offset < target.length; ) {
      const bytes = randomBytes().slice(0, target.length - offset);
      target.set(bytes, offset);
      offset += bytes.length;
    }
    return array;
  };

  if (scope.crypto) {
    scope.crypto.getRandomValues = getRandomValues;
  } else {
    scope.crypto = { getRandomValues };
  }
}

installRandomValues();
