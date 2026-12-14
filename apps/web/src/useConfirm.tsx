import { useCallback, useState } from 'react'
import { ConfirmDialog, type ConfirmOptions } from './components/ConfirmDialog'

/**
 * A themed replacement for window.confirm:
 *   const [confirm, confirmDialog] = useConfirm()
 *   if (await confirm({ title: 'Delete?', confirmLabel: 'Delete' })) …
 *   …and render {confirmDialog} somewhere in the component.
 */
export function useConfirm() {
  const [req, setReq] = useState<(ConfirmOptions & { resolve: (ok: boolean) => void }) | null>(null)
  const confirm = useCallback((o: ConfirmOptions) => new Promise<boolean>((resolve) => setReq({ ...o, resolve })), [])
  const dialog = req && <ConfirmDialog {...req} onDone={(ok) => { req.resolve(ok); setReq(null) }} />
  return [confirm, dialog] as const
}
