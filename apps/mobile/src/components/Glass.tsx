import type { ReactNode } from 'react'
import { View, type ColorValue, type StyleProp, type ViewStyle } from 'react-native'
import { GlassView, isGlassEffectAPIAvailable, isLiquidGlassAvailable } from 'expo-glass-effect'
import { dark, useColors } from '../lib/theme'

/** Liquid Glass on iOS 26 and later. Elsewhere a solid fill, so Android and older iOS keep their look. */
export const hasGlass = isLiquidGlassAvailable() && isGlassEffectAPIAvailable()

export function Glass({ style, tint, fallback, interactive, children }: {
  style?: StyleProp<ViewStyle>
  /** Tints the glass, for a selected item. */
  tint?: ColorValue
  /** Fill used where glass is not available. Defaults to the theme's sand. */
  fallback?: ColorValue
  interactive?: boolean
  children?: ReactNode
}) {
  const c = useColors()
  if (!hasGlass) return <View style={[{ backgroundColor: fallback ?? c.sand }, style]}>{children}</View>
  return (
    <GlassView style={style} tintColor={tint} isInteractive={interactive}
      colorScheme={c === dark ? 'dark' : 'light'}>
      {children}
    </GlassView>
  )
}
