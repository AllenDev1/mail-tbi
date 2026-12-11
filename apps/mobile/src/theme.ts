import { useMemo } from 'react'
import { useColorScheme } from 'react-native'

// Brand tokens shared with the web app (thebrilliantideas.com). Light and dark
// palettes have the same keys; the app follows the phone's appearance setting.
export const light = {
  crimson: '#c9354e',
  crimsonDark: '#a62b44',
  blue: '#2e5eaa',
  blueDark: '#243b7a',
  gold: '#f2b705',
  ink: '#1b1c20',
  ink2: '#16222c',
  paper: '#fbf9f5',
  surface: '#ffffff',
  sand: '#f5f2ec',
  line: '#e7e2d8',
  muted: '#6b6a66',
  link: '#2e5eaa',
  activeBg: '#f6dde2',
  dangerBg: '#fbeaec',
  dangerInk: '#a62b44',
  warnBg: '#fff4ea',
  warnInk: '#b94e12',
  warnText: '#7a3a10',
  white: '#ffffff',
}

export type Colors = typeof light

export const dark: Colors = {
  ...light,
  ink: '#ecebe7',
  ink2: '#d9dce0',
  paper: '#151518',
  surface: '#1c1d21',
  sand: '#26272c',
  line: '#34353b',
  muted: '#9d9b95',
  link: '#8fb1ee',
  activeBg: '#47222b',
  dangerBg: '#3b1d24',
  dangerInk: '#f28c9e',
  warnBg: '#3a2a19',
  warnInk: '#f0a96b',
  warnText: '#f3c79c',
}

export function useColors(): Colors {
  return useColorScheme() === 'dark' ? dark : light
}

/** Styles built from the current palette, rebuilt only when the appearance changes. */
export function useThemedStyles<T>(make: (c: Colors) => T): { c: Colors; s: T } {
  const c = useColors()
  const s = useMemo(() => make(c), [c, make])
  return { c, s }
}
