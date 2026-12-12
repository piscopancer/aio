import { TypeIcon } from 'lucide-react'
import type { ComponentProps, ReactNode } from 'react'
import {
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogForm,
  DialogHeader,
  DialogSaveButton,
} from '@/components/ui/dialog'
import { TextField } from '@/components/ui/text-field'

export function DetailsNameField({
  onValueChange,
  ...props
}: Omit<ComponentProps<typeof TextField>, 'icon' | 'autoFocus' | 'onChange' | 'onClear' | 'onFocus'> & {
  onValueChange: (value: string) => void
}) {
  return (
    <TextField
      {...props}
      icon={TypeIcon}
      autoFocus
      onChange={(event) => onValueChange(event.target.value)}
      onClear={() => onValueChange('')}
      onFocus={(event) => event.target.select()}
    />
  )
}

export function EditDetailsDialogContent({
  children,
  pending,
  saveDisabled,
  onSave,
}: { children: ReactNode; pending: boolean; saveDisabled: boolean; onSave: () => void }) {
  return (
    <DialogContent aria-describedby={undefined} className="max-w-lg">
      <DialogHeader heading="Edit details" />
      <DialogForm onSubmit={onSave}>
        <DialogBody>{children}</DialogBody>
        <DialogFooter cancel={{ type: 'button', disabled: pending }}>
          <DialogSaveButton variant="light" disabled={saveDisabled || pending} />
        </DialogFooter>
      </DialogForm>
    </DialogContent>
  )
}
