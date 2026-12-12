import type { ComponentProps, ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import {
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
} from '@/components/ui/dialog'

export function ConfirmationDialogContent({
  title,
  children,
  action,
  pending,
  variant = 'destructive',
  onConfirm,
  ...contentProps
}: {
  title: ReactNode
  children: ReactNode
  action: ReactNode
  pending: boolean
  variant?: 'destructive' | 'light'
  onConfirm: () => void
} & Pick<ComponentProps<typeof DialogContent>, 'onCloseAutoFocus'>) {
  return (
    <DialogContent {...contentProps}>
      <DialogHeader heading={title} />
      <DialogBody>
        <DialogDescription>{children}</DialogDescription>
      </DialogBody>
      <DialogFooter cancel>
        <Button variant={variant} disabled={pending} onClick={onConfirm}>
          {action}
        </Button>
      </DialogFooter>
    </DialogContent>
  )
}
