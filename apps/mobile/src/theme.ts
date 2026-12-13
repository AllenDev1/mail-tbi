import { useMemo } from 'react'
import { useColorScheme } from 'react-native'

// Brand tokens shared with the web app (apps/web/src/index.css). Coral is the
// logo mark, navy the wordmark. White text on coral fails contrast (2.5:1), so
// coral buttons carry navy text. Light is warm paper, dark is midnight navy;
// both palettes have the same keys and the app follows the phone's setting.
export const light = {
  coral: '#f5836b',
  navy: '#1d2238',
  onCoral: '#1d2238',
  blue: '#2e5eaa',
  gold: '#f2b705',
  ink: '#1d2238',
  ink2: '#2a3050',
  paper: '#fbf6f1',
  surface: '#ffffff',
  sand: '#f4ece4',
  line: '#e6ddd3',
  muted: '#5f6374',
  link: '#b8472f',
  focus: '#f5836b',
  activeBg: '#fbe1d8',
  activeInk: '#a23e28',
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
  ink: '#eef0f5',
  ink2: '#d9dce6',
  paper: '#121726',
  surface: '#1a2034',
  sand: '#242c45',
  line: '#2c3352',
  muted: '#9aa0b4',
  link: '#f5836b',
  activeBg: '#3d2a30',
  activeInk: '#ffffff',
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
