export type Appearance = 'device' | 'light' | 'dark'

// index.html repeats this key and rule to set the theme before the first paint.
const storageKey = 'appearance'
const darkQuery = window.matchMedia('(prefers-color-scheme: dark)')

export function storedAppearance(): Appearance {
  const stored = localStorage.getItem(storageKey)
  return stored === 'light' || stored === 'dark' ? stored : 'device'
}

function applyAppearance() {
  const appearance = storedAppearance()
  const dark = appearance === 'dark' || (appearance === 'device' && darkQuery.matches)
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#1a221d' : '#315c48')
}

export function saveAppearance(appearance: Appearance) {
  localStorage.setItem(storageKey, appearance)
  applyAppearance()
}

export function watchAppearance() {
  applyAppearance()
  darkQuery.addEventListener('change', applyAppearance)
  window.addEventListener('storage', applyAppearance)
}
