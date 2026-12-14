import type { ReactNode } from 'react'
import { View, type ColorValue, type StyleProp, type ViewStyle } from 'react-native'
import { GlassView, isGlassEffectAPIAvailable, isLiquidGlassAvailable } from 'expo-glass-effect'
import { dark, useColors } from '../lib/theme'

/** Liquid Glass on iOS 26 and later. Elsewhere a solid fill, so Android and older iOS keep their look. */
export const hasGlass = isLiquidGlassAvailable() && isGlassEffectAPIAvailable()

// The logo coral darkened until a white label passes 4.5:1 on the glass. Light mode tints
// more, as a white list under the glass lightens it.
export const CORAL_GLASS = { dark: '#c94f36cc', light: '#b8432ef0' }

export function Glass({ style, tint, fallback, interactive, scheme, children }: {
  style?: StyleProp<ViewStyle>
  /** Tints the glass, for a selected item. */
  tint?: ColorValue
  /** Fill used where glass is not available. Defaults to the theme's sand. */
  fallback?: ColorValue
  interactive?: boolean
  /** Forces light or dark glass, for a surface that keeps one look whatever the phone's setting. */
  scheme?: 'light' | 'dark'
  children?: ReactNode
}) {
  const c = useColors()
  if (!hasGlass) return <View style={[{ backgroundColor: fallback ?? c.sand }, style]}>{children}</View>
  return (
    <GlassView style={style} tintColor={tint} isInteractive={interactive}
      colorScheme={scheme ?? (c === dark ? 'dark' : 'light')}>
      {children}
    </GlassView>
  )
}
