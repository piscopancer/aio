import type { LucideIcon } from 'lucide-react'
import { type ComponentProps, type ReactNode, useId } from 'react'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'

export const settingsGroupClasses = {
  root: 'grid gap-0.5',
  header:
    'flex items-center gap-3 rounded-t-[1.25rem] rounded-b-md bg-surface-hover px-5 py-3 text-sm font-semibold [&>svg]:size-4 [&>svg]:shrink-0',
  body: 'rounded-t-md rounded-b-[1.25rem]',
}

export function SettingsGroup({
  title,
  icon,
  description,
  actions,
  children,
}: { title: string; icon: ReactNode; description?: string; actions?: ReactNode; children: ReactNode }) {
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} className={settingsGroupClasses.root}>
      <div className={cn(settingsGroupClasses.header, actions !== undefined && 'py-1.5')}>
        {icon}
        <div className="flex min-w-0 items-baseline gap-3">
          <h2 id={headingId} className="shrink-0">
            {title}
          </h2>
          {description !== undefined && <span className="text-xs font-normal text-muted-foreground">{description}</span>}
        </div>
        {actions !== undefined && <div className="ml-auto flex shrink-0 items-center">{actions}</div>}
      </div>
      <div className={cn(settingsGroupClasses.body, 'grid gap-4 bg-surface px-5 py-4')}>{children}</div>
    </section>
  )
}

export function Field({
  title,
  icon: Icon,
  hint,
  hintId,
  htmlFor,
  actions,
  children,
}: {
  title?: string | undefined
  icon: LucideIcon
  hint: ReactNode
  hintId?: string
  htmlFor?: string
  actions?: ReactNode
  children?: ReactNode
}) {
  return (
    <div className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 has-[[role=switch]:disabled]:opacity-50">
      <Icon aria-hidden="true" className="mt-0.5 size-4" />
      <div className="grid min-w-0 gap-3">
        <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
          <div className="min-w-0 flex-1 basis-44 text-sm">
            {htmlFor === undefined ? (
              title !== undefined && <div className="font-medium">{title}</div>
            ) : (
              <label htmlFor={htmlFor} className="font-medium">
                {title}
              </label>
            )}
            <div id={hintId} className="text-xs leading-relaxed text-muted-foreground">
              {hint}
            </div>
          </div>
          {actions !== undefined && <div className="ml-auto max-w-full">{actions}</div>}
        </div>
        {children}
      </div>
    </div>
  )
}

export function SwitchField({
  title,
  icon,
  hint,
  ...props
}: { title: string; icon: LucideIcon; hint: string } & Pick<
  ComponentProps<typeof Switch>,
  'checked' | 'disabled' | 'onCheckedChange'
>) {
  const id = useId()
  const hintId = `${id}-hint`
  return (
    <Field
      title={title}
      icon={icon}
      hint={hint}
      hintId={hintId}
      htmlFor={id}
      actions={<Switch {...props} id={id} aria-describedby={hintId} className="disabled:opacity-100" />}
    />
  )
}
