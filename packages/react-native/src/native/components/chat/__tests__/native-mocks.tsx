/**
 * Browser-friendly stand-ins for the native modules the chat pulls in, so the
 * real chat components can be rendered with Testing Library.
 */
import React from "react";

const toDomProps = ({
  testID,
  accessibilityLabel,
  accessibilityHint,
  accessibilityRole: _role,
  accessibilityState,
  disabled,
  className,
  accessibilityElementsHidden,
}: any) => ({
  "aria-hidden": accessibilityElementsHidden || undefined,
  "data-testid": testID,
  "aria-label": accessibilityLabel,
  title: accessibilityHint,
  disabled: (disabled ?? accessibilityState?.disabled) || undefined,
  className,
});

const box =
  (tag: string) =>
  ({ children, ...props }: any) =>
    React.createElement(tag, toDomProps(props), children);

const Pressable = ({ children, onPress, onLongPress, ...props }: any) =>
  React.createElement(
    "div",
    {
      ...toDomProps(props),
      role: "button",
      onClick: (event: any) => {
        event.stopPropagation();
        if (!props.disabled) onPress?.();
      },
      onContextMenu: (event: any) => {
        event.stopPropagation();
        onLongPress?.();
      },
    },
    typeof children === "function" ? children({ pressed: false }) : children,
  );

const TextInput = React.forwardRef(
  (
    { value, onChangeText, placeholder, editable, onFocus, onBlur, ...props }: any,
    ref: any,
  ) => {
    React.useImperativeHandle(ref, () => ({ focus() {}, blur() {} }));
    return React.createElement("textarea", {
      ...toDomProps(props),
      value: value ?? "",
      placeholder,
      readOnly: editable === false,
      onFocus,
      onBlur,
      onChange: (event: any) => onChangeText?.(event.target.value),
    });
  },
);

class AnimatedValue {
  interpolate(): this {
    return this;
  }
  setValue() {}
  stopAnimation() {}
}
const animation = () => ({ start() {}, stop() {}, reset() {} });

export const reactNative = {
  View: box("div"),
  Text: box("span"),
  Image: () => null,
  ScrollView: box("div"),
  FlatList: () => null,
  ActivityIndicator: () => null,
  Modal: ({ visible, children }: any) => (visible ? children : null),
  Pressable,
  TouchableOpacity: Pressable,
  TextInput,
  StyleSheet: {
    absoluteFill: {},
    hairlineWidth: 1,
    create: (styles: unknown) => styles,
    flatten: (style: unknown) => style,
  },
  Platform: { OS: "ios", select: (options: any) => options.ios },
  Keyboard: { dismiss() {}, addListener: () => ({ remove() {} }) },
  AccessibilityInfo: {
    announceForAccessibility() {},
    isReduceMotionEnabled: async () => false,
    addEventListener: () => ({ remove() {} }),
  },
  AppState: { addEventListener: () => ({ remove() {} }) },
  Linking: { openURL: async () => {}, openSettings: async () => {} },
  Dimensions: { get: () => ({ width: 390, height: 844 }) },
  useWindowDimensions: () => ({ width: 390, height: 844 }),
  useColorScheme: () => "light",
  Easing: new Proxy({}, { get: () => () => 0 }),
  Animated: {
    Value: AnimatedValue,
    View: box("div"),
    Text: box("span"),
    timing: animation,
    spring: animation,
    sequence: animation,
    parallel: animation,
    stagger: animation,
    loop: animation,
    delay: animation,
  },
};

export const safeArea = {
  SafeAreaProvider: box("div"),
  SafeAreaView: box("div"),
  SafeAreaInsetsContext: React.createContext(null),
};

export const gestureHandler = { GestureHandlerRootView: box("div") };

export const flashList = {
  FlashList: React.forwardRef(
    (
      {
        data,
        renderItem,
        keyExtractor,
        ListHeaderComponent,
        ListFooterComponent,
      }: any,
      ref: any,
    ) => {
      React.useImperativeHandle(ref, () => ({ scrollToEnd() {} }));
      return (
        <div>
          {ListHeaderComponent}
          {data.map((item: any, index: number) => (
            <div key={keyExtractor(item, index)}>
              {renderItem({ item, index })}
            </div>
          ))}
          {ListFooterComponent}
        </div>
      );
    },
  ),
};

/**
 * Mirrors the part of @gorhom/bottom-sheet that matters here: a modal throws
 * without a provider, and renders inside the nearest provider's container.
 */
const SheetContext = React.createContext<{ id: string } | null>(null);
let nextProviderId = 0;

export const bottomSheet = {
  BottomSheetModalProvider: ({ children }: any) => {
    const [value] = React.useState(() => ({ id: `host-${nextProviderId++}` }));
    return (
      <SheetContext.Provider value={value}>
        <div data-testid="sheet-provider" id={value.id}>
          {children}
        </div>
      </SheetContext.Provider>
    );
  },
  useBottomSheetModalInternal: (unsafe?: boolean) => {
    const value = React.useContext(SheetContext);
    if (!value && unsafe !== true) {
      throw "'BottomSheetModalInternalContext' cannot be null!";
    }
    return value;
  },
  BottomSheetModal: React.forwardRef(({ children }: any, ref: any) => {
    const host = bottomSheet.useBottomSheetModalInternal();
    const [open, setOpen] = React.useState(false);
    React.useImperativeHandle(ref, () => ({
      present: () => setOpen(true),
      dismiss: () => setOpen(false),
      close: () => setOpen(false),
    }));
    return open ? (
      <section data-testid="open-sheet" data-host={host!.id}>
        {children}
      </section>
    ) : null;
  }),
  BottomSheetView: box("div"),
  BottomSheetScrollView: box("div"),
  BottomSheetBackdrop: () => null,
};

export const reanimated = {
  default: { View: box("div") },
  useAnimatedStyle: () => ({}),
  useReducedMotion: () => false,
  useSharedValue: (value: unknown) => ({ value }),
  withTiming: (value: unknown) => value,
  useDerivedValue: (fn: () => unknown) => ({ value: fn() }),
};

export const keyboardController = {
  KeyboardProvider: ({ children }: any) => children,
  useReanimatedKeyboardAnimation: () => ({ height: { value: 0 }, progress: { value: 0 } }),
};

export const icon = {
  default: ({ name }: any) => <i data-icon={name} />,
};

export const mentions = {
  useMentions: ({ value, onChange }: any) => ({
    textInputProps: { value, onChangeText: onChange },
    triggers: { mention: {} },
  }),
};
