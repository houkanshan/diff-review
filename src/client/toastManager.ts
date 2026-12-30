import { Toast } from '@base-ui/react/toast'

export const toastManager = Toast.createToastManager()

export function showErrorToast(title: string, message: string): void {
  toastManager.add({ title: `${title}: ${message}`, priority: 'high', timeout: 10_000 })
}
