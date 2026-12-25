import React, { createContext, useContext, ReactNode, useMemo } from "react";
import { Platform } from "react-native";
import { readableOn } from "../lib/color";

// ============================================================================
// Theme Types
// ============================================================================

/**
 * Shadow style compatible with React Native
 */
export interface AjoraShadow {
  shadowColor: string;
  shadowOffset: { width: number; height: number };
  shadowOpacity: number;
  shadowRadius: number;
  elevation: number;
}

/**
 * Complete color palette for Ajora components
 */
export interface AjoraColors {
  /** Primary brand color */
  primary: string;
  /**
   * Icons and text on `primary`. Black or white, whichever is readable, when
   * only `primary` is customized.
   */
  onPrimary: string;
  /** Primary color variant (darker/lighter) */
  primaryVariant: string;
  /** Background color for screens */
  background: string;
  /** Surface color for cards/containers */
  surface: string;
  /** Primary text color */
  text: string;
  /** Secondary/muted text color */
  textSecondary: string;
  /** Border color */
  border: string;
  /** Error text and icons */
  error: string;
  /** Background behind error text */
  errorBackground: string;
  /** Success color */
  success: string;
  /** Warning color */
  warning: string;
  /** User message bubble background */
  userBubble: string;
  /** User message bubble text */
  userBubbleText: string;
  /**
   * Background of blocks that belong to an answer, such as the loading dots.
   * The answer's text itself has no bubble.
   */
  assistantBubble: string;
  /** Assistant message bubble text */
  assistantBubbleText: string;
  /** Input background */
  inputBackground: string;
  /** Placeholder text */
  placeholder: string;
  /** Icon default color */
  iconDefault: string;
  /** Icon active/highlighted color */
  iconActive: string;
  /** Selected item background (menus, lists) */
  itemSelected: string;
  /** Selected item text */
  itemSelectedText: string;
}

/**
 * Typography configuration
 */
export interface AjoraTypography {
  /** Font family for regular weight */
  regular: string;
  /** Font family for medium weight */
  medium: string;
  /** Font family for bold weight */
  bold: string;
  /** Font family of the assistant's answers and of large titles */
  reading: string;
  /** Font sizes */
  sizes: {
    xs: number;
    sm: number;
    md: number;
    lg: number;
    xl: number;
    xxl: number;
  };
  /** Line heights */
  lineHeights: {
    tight: number;
    normal: number;
    relaxed: number;
  };
}

/**
 * Spacing scale
 */
export interface AjoraSpacing {
  xs: number;
  sm: number;
  md: number;
  lg: number;
  xl: number;
  xxl: number;
}

/**
 * Border radius scale
 */
export interface AjoraBorderRadius {
  none: number;
  sm: number;
  md: number;
  lg: number;
  xl: number;
  full: number;
}

/**
 * Shadow presets
 */
export interface AjoraShadows {
  none: AjoraShadow;
  sm: AjoraShadow;
  md: AjoraShadow;
  lg: AjoraShadow;
}

/**
 * Complete Ajora theme configuration
 */
export interface AjoraTheme {
  /** Color scheme name */
  name: "light" | "dark" | "custom";
  /** Color palette */
  colors: AjoraColors;
  /** Typography settings */
  typography: AjoraTypography;
  /** Spacing scale */
  spacing: AjoraSpacing;
  /** Border radius scale */
  borderRadius: AjoraBorderRadius;
  /** Shadow presets */
  shadows: AjoraShadows;
}

/**
 * Deep partial type utility for nested partial objects
 */
export type DeepPartial<T> = {
  [P in keyof T]?: T[P] extends object ? DeepPartial<T[P]> : T[P];
};

/**
 * Partial theme type for customization
 */
export type AjoraThemeCustomization = DeepPartial<Omit<AjoraTheme, "name">> & {
  name?: AjoraTheme["name"];
};

// ============================================================================
// Default Themes
// ============================================================================

const defaultSpacing: AjoraSpacing = {
  xs: 4,
  sm: 8,
  md: 16,
  lg: 24,
  xl: 32,
  xxl: 48,
};

const defaultBorderRadius: AjoraBorderRadius = {
  none: 0,
  sm: 4,
  md: 8,
  lg: 12,
  xl: 16,
  full: 9999,
};

const defaultTypography: AjoraTypography = {
  regular: Platform.select({ ios: "System", android: "Roboto" }) ?? "System",
  medium:
    Platform.select({ ios: "System", android: "Roboto-Medium" }) ?? "System",
  bold: Platform.select({ ios: "System", android: "Roboto-Bold" }) ?? "System",
  reading: Platform.select({ ios: "Georgia", android: "serif" }) ?? "Georgia",
  sizes: {
    xs: 10,
    sm: 12,
    md: 14,
    lg: 16,
    xl: 20,
    xxl: 24,
  },
  lineHeights: {
    tight: 1.2,
    normal: 1.5,
    relaxed: 1.75,
  },
};

const defaultShadows: AjoraShadows = {
  none: {
    shadowColor: "transparent",
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0,
    shadowRadius: 0,
    elevation: 0,
  },
  sm: {
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.1,
    shadowRadius: 2,
    elevation: 2,
  },
  md: {
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 4,
    elevation: 4,
  },
  lg: {
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.2,
    shadowRadius: 8,
    elevation: 8,
  },
};

/**
 * Default light theme: warm paper, ink text and one clay accent.
 */
export const lightTheme: AjoraTheme = {
  name: "light",
  colors: {
    primary: "#C15F3C",
    onPrimary: "#FFFFFF",
    primaryVariant: "#A84F2F",
    background: "#FAF9F5",
    surface: "#FFFFFF",
    text: "#141413",
    textSecondary: "#6B6A64",
    border: "#DEDCD3",
    error: "#7F2C28",
    errorBackground: "#F7ECEC",
    success: "#265B19",
    warning: "#5A4815",
    userBubble: "#F0EEE6",
    userBubbleText: "#141413",
    assistantBubble: "#F5F4ED",
    assistantBubbleText: "#141413",
    inputBackground: "#FFFFFF",
    placeholder: "#73726C",
    iconDefault: "#6B6A64",
    iconActive: "#141413",
    itemSelected: "#F0EEE6",
    itemSelectedText: "#141413",
  },
  typography: defaultTypography,
  spacing: defaultSpacing,
  borderRadius: defaultBorderRadius,
  shadows: defaultShadows,
};

/**
 * Default dark theme
 */
export const darkTheme: AjoraTheme = {
  name: "dark",
  colors: {
    primary: "#D97757",
    onPrimary: "#FFFFFF",
    primaryVariant: "#C6613F",
    background: "#262624",
    surface: "#30302E",
    text: "#FAF9F5",
    textSecondary: "#B5B3A9",
    border: "#474641",
    error: "#EE8884",
    errorBackground: "#4A2A28",
    success: "#7AB948",
    warning: "#D1A041",
    userBubble: "#3D3D3A",
    userBubbleText: "#FAF9F5",
    assistantBubble: "#30302E",
    assistantBubbleText: "#FAF9F5",
    inputBackground: "#30302E",
    placeholder: "#9C9A92",
    iconDefault: "#B5B3A9",
    iconActive: "#FAF9F5",
    itemSelected: "#3B3A37",
    itemSelectedText: "#FAF9F5",
  },
  typography: defaultTypography,
  spacing: defaultSpacing,
  borderRadius: defaultBorderRadius,
  shadows: defaultShadows,
};

// ============================================================================
// Theme Context
// ============================================================================

const AjoraThemeContext = createContext<AjoraTheme | null>(null);

export interface AjoraThemeProviderProps {
  children: ReactNode;
  /** Custom theme to use */
  theme?: AjoraThemeCustomization;
  /** Use dark mode (default: false) */
  darkMode?: boolean;
}

/**
 * Deep merge utility for theme objects
 */
function deepMerge<T extends Record<string, any>>(
  target: T,
  source: Partial<T>,
): T {
  const result = { ...target };

  for (const key in source) {
    if (source[key] !== undefined) {
      if (
        typeof source[key] === "object" &&
        source[key] !== null &&
        !Array.isArray(source[key]) &&
        typeof target[key] === "object" &&
        target[key] !== null
      ) {
        result[key] = deepMerge(target[key], source[key] as any);
      } else {
        result[key] = source[key] as any;
      }
    }
  }

  return result;
}

function customizeTheme(
  base: AjoraTheme,
  customizations: AjoraThemeCustomization,
): AjoraTheme {
  const theme = deepMerge(base, customizations as Partial<AjoraTheme>);
  const { primary, onPrimary } = customizations.colors ?? {};
  if (primary && !onPrimary) {
    theme.colors = { ...theme.colors, onPrimary: readableOn(primary) };
  }
  return theme;
}

/**
 * Theme provider component
 * Wraps your app to provide theming to all Ajora components
 *
 * @example
 * ```tsx
 * <AjoraThemeProvider darkMode>
 *   <AjoraChat ... />
 * </AjoraThemeProvider>
 *
 * // With custom theme
 * <AjoraThemeProvider theme={{ colors: { primary: '#FF5722' } }}>
 *   <AjoraChat ... />
 * </AjoraThemeProvider>
 * ```
 */
export function AjoraThemeProvider({
  children,
  theme,
  darkMode = false,
}: AjoraThemeProviderProps) {
  const baseTheme = darkMode ? darkTheme : lightTheme;

  const mergedTheme = useMemo(() => {
    if (!theme) return baseTheme;
    return customizeTheme(baseTheme, theme);
  }, [baseTheme, theme]);

  return (
    <AjoraThemeContext.Provider value={mergedTheme}>
      {children}
    </AjoraThemeContext.Provider>
  );
}

/**
 * Hook to access the current theme
 * Returns the default light theme if no provider is found
 *
 * @example
 * ```tsx
 * function MyComponent() {
 *   const theme = useAjoraTheme();
 *   return <View style={{ backgroundColor: theme.colors.background }} />;
 * }
 * ```
 */
export function useAjoraTheme(): AjoraTheme {
  const theme = useContext(AjoraThemeContext);
  return theme ?? lightTheme;
}

/**
 * Hook to access theme colors only
 * Convenience hook for simpler color access
 */
export function useAjoraColors(): AjoraColors {
  const theme = useAjoraTheme();
  return theme.colors;
}

/**
 * Hook to access theme spacing only
 */
export function useAjoraSpacing(): AjoraSpacing {
  const theme = useAjoraTheme();
  return theme.spacing;
}

/**
 * Utility to create a custom theme by extending the base themes
 */
export function createAjoraTheme(
  customizations: AjoraThemeCustomization,
  baseTheme: "light" | "dark" = "light",
): AjoraTheme {
  const base = baseTheme === "dark" ? darkTheme : lightTheme;
  return customizeTheme(base, customizations);
}
