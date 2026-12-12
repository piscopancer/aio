import { type ComponentProps, useId } from 'react'
import { type FieldLabelProps, LabeledField } from '@/components/ui/field-label'

/** Text area with its label above it, styled like the text fields, for text that may run over several lines. */
function TextAreaField({
  label,
  icon,
  hint,
  className,
  ...props
}: ComponentProps<'textarea'> & FieldLabelProps & { label: string }) {
  const id = useId()
  return (
    <LabeledField htmlFor={id} label={label} icon={icon} hint={hint} className={className}>
      <textarea
        id={id}
        className="field-sizing-content min-h-20 w-full min-w-0 resize-none rounded-md border border-transparent bg-secondary px-3 py-2.5 text-sm outline-none select-text placeholder:text-subtle-foreground focus-visible:border-input focus-visible:bg-accent disabled:opacity-50"
        {...props}
      />
    </LabeledField>
  )
}

export { TextAreaField }
