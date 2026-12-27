import { createContext, useContext, useLayoutEffect, useMemo, useState } from 'react'
import { themes, DEFAULT_THEME } from './tokens'

const STORAGE_KEY = 'rhodex-theme'
const ThemeContext = createContext(null)

function applyTheme(themeId) {
  const theme = themes[themeId] ?? themes[DEFAULT_THEME]
  const root = document.documentElement
  // Themes don't all define the same tokens: clear the last theme's, or its extras linger
  for (const { tokens } of Object.values(themes)) {
    for (const key of Object.keys(tokens)) if (!(key in theme.tokens)) root.style.removeProperty(`--rhodex-${key}`)
  }
  for (const [key, value] of Object.entries(theme.tokens)) {
    root.style.setProperty(`--rhodex-${key}`, value)
  }
  root.setAttribute('data-theme', theme.id)
}

export function ThemeProvider({ children }) {
  const [themeId, setThemeId] = useState(() => {
    if (typeof window === 'undefined') return DEFAULT_THEME
    return window.localStorage.getItem(STORAGE_KEY) || DEFAULT_THEME
  })

  // Layout effect (not a plain effect) so the --rhodex-* vars land on
  // :root before the browser paints the first frame — an ordinary effect
  // runs after paint and produces a visible flash of unstyled content.
  useLayoutEffect(() => {
    applyTheme(themeId)
    window.localStorage.setItem(STORAGE_KEY, themeId)
  }, [themeId])

  const value = useMemo(() => ({
    themeId,
    theme: themes[themeId] ?? themes[DEFAULT_THEME],
    setTheme: (id) => themes[id] && setThemeId(id),
    themes: Object.values(themes),
  }), [themeId])

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}

export function useTheme() {
  const ctx = useContext(ThemeContext)
  if (!ctx) throw new Error('useTheme must be used within a ThemeProvider')
  return ctx
}