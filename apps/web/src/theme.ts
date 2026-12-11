import { useEffect, useState } from 'react'

/**
 * Light / dark appearance. "system" follows the operating system and is the
 * default; an explicit choice is remembered in this browser only.
 *
 * The resolved theme is written to <html data-theme="light|dark">, which
 * index.css reads. It is updated when the system setting changes, and when
 * another tab changes the choice.
 */
export type ThemePref = 'system' | 'light' | 'dark'

const KEY = 'tbi-theme'
const listeners = new Set<() => void>()
const darkQuery = window.matchMedia('(prefers-color-scheme: dark)')

export function themePref(): ThemePref {
  try {
    const v = localStorage.getItem(KEY)
    if (v === 'light' || v === 'dark') return v
  } catch { /* storage blocked: follow the system */ }
  return 'system'
}

function isDark(pref: ThemePref) {
  return pref === 'dark' || (pref === 'system' && darkQuery.matches)
}

export function setThemePref(pref: ThemePref) {
  try {
    if (pref === 'system') localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, pref)
  } catch { /* still applies to this page */ }
  applyTheme()
}

/** Writes the theme to the page. Called once before the first render. */
export function applyTheme() {
  const dark = isDark(themePref())
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#151518' : '#c9354e')
  listeners.forEach((l) => l())
}

darkQuery.addEventListener('change', applyTheme)
window.addEventListener('storage', (e) => { if (e.key === KEY || e.key === null) applyTheme() })

/** The stored choice and whether the page is dark right now. */
export function useTheme() {
  const read = () => {
    const pref = themePref()
    return { pref, dark: isDark(pref) }
  }
  const [state, setState] = useState(read)
  useEffect(() => {
    const l = () => setState(read())
    listeners.add(l)
    return () => { listeners.delete(l) }
  }, [])
  return state
}
