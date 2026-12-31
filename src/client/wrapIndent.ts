// Hanging indents for soft-wrapped diff lines. Pierre has no option for this, so each rendered row is
// tagged after render and styled through `unsafeCSS`. Monitor's chat has a copy in `src/gui/lib/wrapIndent.ts`.

export const TAB_SIZE = 2
/** Room for the arrow in front of a wrapped code row. */
const ARROW_COLUMNS = 2
const PROSE_FILE = /\.(?:md|mdx|markdown)$/i
/** Blockquote markers, then an optional list marker with an optional task checkbox. */
const PROSE_PREFIX = /^\s*(?:>[ \t]?)*\s*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)?/

export function isProseFile(path: string): boolean {
  return PROSE_FILE.test(path)
}

function columns(text: string): number {
  let column = 0
  for (const character of text) column += character === '\t' ? TAB_SIZE - (column % TAB_SIZE) : 1
  return column
}

/** Columns that wrapped rows of `line` are indented by. Code leaves room for the arrow; prose aligns with its text. */
export function wrapIndent(line: string, prose: boolean): number {
  const prefix = (prose ? PROSE_PREFIX : /^\s*/).exec(line.replace(/[\r\n]+$/, ''))?.[0] ?? ''
  const indent = columns(prefix) + (prose ? 0 : ARROW_COLUMNS)
  // Browsers measure tab stops from the hanging edge, so it has to sit on one.
  return line.includes('\t') ? Math.ceil(indent / TAB_SIZE) * TAB_SIZE : indent
}

/** Tag the rows Pierre just rendered. Runs before it measures row heights, and reads no layout. */
export function applyWrapIndents(host: HTMLElement, path: string): void {
  const prose = isProseFile(path)
  for (const row of host.shadowRoot?.querySelectorAll<HTMLElement>('[data-line]:not([data-wrap-indent])') ?? []) {
    const text = row.textContent ?? ''
    row.style.setProperty('--wrap-indent', String(wrapIndent(text, prose)))
    // A blank line never wraps, but split view can stretch it.
    row.dataset.wrapIndent = prose || text.trim() === '' ? 'prose' : 'code'
  }
}

const ARROW = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 14 16' fill='none' stroke='%23888' stroke-opacity='.8'%3E%3Cpath d='M2.5 3.5v5h8M8 6l2.5 2.5L8 11'/%3E%3C/svg%3E")`

/**
 * Deep indentation is capped at a share of the row, so narrow columns keep room for text.
 * The arrow box starts at the second visual row, so it is empty unless the row is taller than one line.
 * In split view a row is also taller when the other side wraps: there, a box that starts below the end of
 * the text covers the arrows that have none beside them.
 */
export const wrapIndentCSS = `
[data-overflow="wrap"] {
  container: wrapped-code / inline-size;
  --wrap-line-start: 1ch;
  &[data-indicators="classic"] { --wrap-line-start: 2ch; }
  & [data-line][data-wrap-indent] {
    --wrap-indent-max: 40cqi;
    --wrap-hang: min(var(--wrap-indent) * 1ch, round(down, var(--wrap-indent-max), ${TAB_SIZE}ch));
    padding-inline-start: calc(var(--wrap-line-start) + var(--wrap-hang));
    text-indent: calc(-1 * var(--wrap-hang));
  }
  & [data-line][data-wrap-indent]::before { text-indent: 0; }
  &[data-diff-type="single"] [data-line][data-wrap-indent="code"]::after,
  &[data-diff-type="split"] [data-line][data-wrap-indent="code"]::before {
    content: "";
    position: absolute;
    top: 1lh;
    bottom: 0;
    left: calc(var(--wrap-line-start) + var(--wrap-hang) - ${ARROW_COLUMNS}ch);
    width: ${ARROW_COLUMNS}ch;
    background: ${ARROW} 0 0 / ${ARROW_COLUMNS}ch 1lh repeat-y;
    pointer-events: none;
  }
  &[data-diff-type="split"] [data-line][data-wrap-indent] {
    --wrap-indent-max: 18cqi;
    overflow: clip;
  }
  &[data-diff-type="split"] [data-line][data-wrap-indent="code"]::after {
    content: "";
    position: absolute;
    left: calc(var(--wrap-line-start) + var(--wrap-hang) - ${ARROW_COLUMNS}ch);
    width: ${ARROW_COLUMNS}ch;
    height: 9999lh;
    margin-top: 1lh;
    background-color: inherit;
    pointer-events: none;
  }
}`
