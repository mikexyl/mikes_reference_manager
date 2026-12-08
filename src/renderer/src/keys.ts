/** How the shortcut modifier is written in tooltips: ⌘ on macOS, Ctrl elsewhere. */
export const IS_MAC = navigator.userAgent.includes('Mac OS X')
export const shortcut = (key: string): string => (IS_MAC ? `⌘${key}` : `Ctrl+${key}`)
