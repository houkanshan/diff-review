import { HostPortal } from './HostPortal'
import { Toast } from '@base-ui/react/toast'
import type { ReactNode } from 'react'

const toastManager = Toast.createToastManager()

export function showCopiedToast(title = 'Copied', timeout = 1600) {
  toastManager.add({
    id: 'copied',
    title,
    timeout,
  })
}

export function ToastHost({ children }: { children: ReactNode }) {
  return (
    <Toast.Provider toastManager={toastManager}>
      {children}
      <HostPortal portal={Toast.Portal}>
        <Toast.Viewport className="toast-viewport">
          <ToastList />
        </Toast.Viewport>
      </HostPortal>
    </Toast.Provider>
  )
}

function ToastList() {
  const { toasts } = Toast.useToastManager()
  return toasts.map((toast) => (
    <Toast.Root key={toast.id} toast={toast} className="toast">
      <Toast.Content className="toast-content">
        <Toast.Title className="toast-title" />
      </Toast.Content>
    </Toast.Root>
  ))
}
