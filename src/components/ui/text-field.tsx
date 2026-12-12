import { type ComponentProps, type ReactNode, useId } from 'react'
import { type FieldLabelProps, LabeledField } from '@/components/ui/field-label'
import { Input, InputFrame } from '@/components/ui/input'
import { cn } from '@/lib/utils'

/** Input with its label above it, and a cross that empties it when `onClear` is given. */
function TextField({
  label,
  icon,
  hint,
  className,
  onClear,
  art,
  ...props
}: ComponentProps<typeof Input> & FieldLabelProps & { label: string; onClear?: () => void; art?: ReactNode }) {
  const id = useId()
  const clearable = onClear !== undefined && props.value !== '' && props.disabled !== true
  return (
    <LabeledField htmlFor={id} label={label} icon={icon} hint={hint} className={className}>
      <InputFrame art={art} onClear={clearable ? onClear : undefined}>
        <Input id={id} className={cn(art !== undefined && 'pl-9', clearable && 'pr-9')} {...props} />
      </InputFrame>
    </LabeledField>
  )
}

function NumericTextField({
  onValueChange,
  className,
  ...props
}: Omit<ComponentProps<typeof TextField>, 'onChange' | 'inputMode'> & {
  onValueChange: (value: string) => void
}) {
  return (
    <TextField
      {...props}
      inputMode="numeric"
      onChange={(event) => onValueChange(event.target.value.replace(/\D/g, ''))}
      className={cn('[&_input]:tabular-nums', className)}
    />
  )
}

export { NumericTextField, TextField }
