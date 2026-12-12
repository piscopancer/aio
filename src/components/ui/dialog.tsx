import { LoaderCircleIcon, XIcon } from 'lucide-react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { type ComponentProps, type ComponentType, type ReactNode, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export const dialogSurfaceClass = 'overflow-hidden rounded-xl border bg-card'
export const dialogTitleClass = 'text-2xl leading-tight font-bold'
export const dialogCloseButtonStyle = { variant: 'ghost', size: 'icon', className: 'hover:bg-accent' } as const

/** Waits for the current overlay to release focus before opening a dialog from it. */
export function useOpenDialogAfterClose(openDialog: () => void, { restoreFocus = true } = {}) {
  const pending = useRef(false)
  return {
    openAfterClose: () => {
      pending.current = true
    },
    onCloseAutoFocus: (event: Event) => {
      if (!pending.current) return
      pending.current = false
      if (!restoreFocus) event.preventDefault()
      openDialog()
    },
  }
}

function Dialog(props: ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />
}

function DialogTrigger(props: ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogCancel(props: Pick<ComponentProps<typeof Button>, 'disabled' | 'type'>) {
  return (
    <DialogPrimitive.Close data-slot="dialog-close" asChild>
      <Button variant="ghost" {...props}>
        Cancel
      </Button>
    </DialogPrimitive.Close>
  )
}

function DialogSaveButton({
  busy = false,
  disabled,
  variant,
}: Pick<ComponentProps<typeof Button>, 'disabled' | 'variant'> & { busy?: boolean }) {
  return (
    <Button type="submit" variant={variant} disabled={disabled || busy}>
      {busy && <LoaderCircleIcon className="animate-spin" />}
      Save
    </Button>
  )
}

/** Centered card that never outgrows the window: a column of header, body and footer in which only `DialogBody` scrolls. */
function DialogContent({ className, children, ...props }: ComponentProps<typeof DialogPrimitive.Content>) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/70 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        className={cn(
          'fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100dvh-4rem)] w-full max-w-md -translate-x-1/2 -translate-y-1/2 flex-col shadow-2xl outline-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95',
          dialogSurfaceClass,
          className,
        )}
        {...props}
      >
        {children}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  )
}

/** Top band of title and description, divided from the body, with the close cross level with the first line of the title. */
function DialogHeader({
  className,
  heading,
  children,
  closeComponent: Close = DialogPrimitive.Close,
  ...props
}: ComponentProps<'div'> & {
  heading?: ReactNode
  closeComponent?: ComponentType<ComponentProps<typeof DialogPrimitive.Close>>
}) {
  return (
    <div
      data-slot="dialog-header"
      className={cn('flex shrink-0 items-start gap-4 border-b px-6 py-5', className)}
      {...props}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        {heading !== undefined && (
          <DialogPrimitive.Title data-slot="dialog-title" className={dialogTitleClass}>
            {heading}
          </DialogPrimitive.Title>
        )}
        {children}
      </div>
      <div className="-mr-2 flex h-lh items-center text-2xl leading-tight">
        <Button asChild {...dialogCloseButtonStyle}>
          <Close>
            <XIcon />
            <span className="sr-only">Close</span>
          </Close>
        </Button>
      </div>
    </div>
  )
}

/** The part between header and footer, scrolling on its own when the dialog reaches the window's height. */
function DialogBody({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="dialog-body"
      className={cn('flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-6 *:shrink-0', className)}
      {...props}
    />
  )
}

/** Darker band along the dialog's bottom edge, lying a step below the body, which casts a soft shadow onto its top. */
function DialogFooter({
  className,
  cancel,
  children,
  ...props
}: ComponentProps<'div'> & { cancel?: true | ComponentProps<typeof DialogCancel> }) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        'flex shrink-0 justify-end gap-2 border-t bg-background/60 px-6 py-4 shadow-[inset_0_8px_10px_-8px_oklch(0_0_0/45%)]',
        className,
      )}
      {...props}
    >
      {cancel && <DialogCancel {...(cancel === true ? {} : cancel)} />}
      {children}
    </div>
  )
}

function DialogForm({
  className,
  onSubmit,
  ...props
}: ComponentProps<'form'> & { onSubmit: NonNullable<ComponentProps<'form'>['onSubmit']> }) {
  return (
    <form
      className={cn('flex min-h-0 flex-col', className)}
      onSubmit={(event) => {
        event.preventDefault()
        onSubmit(event)
      }}
      {...props}
    />
  )
}

function DialogDescription({ className, ...props }: ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn('text-sm text-muted-foreground', className)}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogForm,
  DialogHeader,
  DialogSaveButton,
  DialogTrigger,
}
