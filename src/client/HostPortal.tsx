import type { ComponentType, ReactNode } from 'react'
import { usePortalContainer } from './hostEnvironment'

type PortalPart = ComponentType<{ container?: HTMLElement; children?: ReactNode }>

/** Renders a Base UI portal part into the hosted client's own root instead of the host body. */
export function HostPortal({ portal: Portal, children }: { portal: PortalPart; children?: ReactNode }) {
  const container = usePortalContainer()
  return <Portal container={container}>{children}</Portal>
}
