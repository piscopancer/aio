import type { ReactNode } from 'react'
import { type ExternalToast, toast } from 'sonner'
import { create } from 'zustand'
import { ToastAction } from '@/components/toast-action'
import { type CommandCall, CommandError } from '@/lib/ipc'

/** What the details dialog shows of a failure: the readable message, the backend call it came from, the error as it arrived and where the frontend threw it. */
export type ErrorReport = {
  readonly message: string
  readonly call: CommandCall | null
  readonly raw: unknown
  readonly stack: string | null
}

/** The failure whose details are open, `null` while the dialog is closed. */
export const useErrorDetails = create<ErrorReport | null>()(() => null)

export const closeErrorDetails = () => useErrorDetails.setState(null, true)

function describe(error: unknown) {
  if (error instanceof CommandError)
    return { message: error.message, call: error.call, raw: error.error, stack: error.stack ?? null }
  if (error instanceof Error)
    return {
      message: error.message,
      call: null,
      raw: { name: error.name, message: error.message },
      stack: error.stack ?? null,
    }
  return { message: String(error), call: null, raw: error, stack: null }
}

/** Keep the report readable as plain text even when the toast includes artwork. */
export function reportError(error: unknown, context?: string | { text: string; content: ReactNode }, options?: ExternalToast) {
  const described = describe(error)
  const text = typeof context === 'object' ? context.text : context
  const report: ErrorReport = {
    ...described,
    message: text === undefined ? described.message : `${text}: ${described.message}`,
  }
  const message = typeof context === 'object' ? <>{context.content}: {described.message}</> : report.message
  const id = toast.error(message, {
    ...options,
    action: (
      <ToastAction
        label="Details"
        onOpen={() => {
          useErrorDetails.setState(report, true)
          if (options?.dismissible !== false) toast.dismiss(id)
        }}
      />
    ),
  })
}
