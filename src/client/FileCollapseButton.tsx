import { ChevronDown } from 'lucide-react'

/** Leads every file header: points down while the file is expanded and right while it is collapsed. */
export function FileCollapseButton({ filePath, collapsed, onToggle }: {
  filePath: string
  collapsed: boolean
  onToggle(): void
}) {
  return (
    <button
      type="button"
      className="file-collapse-button"
      data-file-id={filePath}
      aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${filePath}`}
      aria-expanded={!collapsed}
      onClick={(event) => {
        // The surrounding header also toggles on click.
        event.stopPropagation()
        onToggle()
      }}
    >
      <ChevronDown />
    </button>
  )
}
