/**
 * Rewrites the standalone stylesheet for a shadow root in a host page: document selectors target
 * the shadow host or the client root, and viewport breakpoints and units follow the host-provided
 * box, which is a size container.
 */
export function scopeStylesForHost(css: string): string {
  const scoped = css
    .replace(/:root\[data-theme='(light|dark)'\]/g, ":host([data-theme='$1'])")
    .replace(/:root:not\(\[data-theme='light'\]\)/g, ":host(:not([data-theme='light']))")
    .replace(/:root\b/g, ':host')
    .replace(/(^|\n)html,\s*body,\s*#root\s*\{/g, '$1.diff-review-host-root {')
    .replace(/(^|\n)body\s*\{/g, '$1.diff-review-host-root {')
    .replace(/\bbody\.resizing-panels\b/g, '.diff-review-host-root.resizing-panels')
    .replace(/@media\s*\((max|min)-width:/g, '@container ($1-width:')
    .replace(/(\d)[ds]?v([wh])\b/g, '$1cq$2')
  const leftover = /(^|[\s,}])(html|body)(?=[\s,.{:[])|:root\b|@media\s*\((?:max|min)-width|\d[ds]?v[wh]\b/.exec(scoped)
  if (leftover) throw new Error(`Diff Review host styles left a document-scoped rule: ${leftover[0].trim()}`)
  return scoped
}
