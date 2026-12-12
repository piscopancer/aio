import { cn } from '@/lib/utils'

export function TextSkeleton({ className }: { className: string }) {
  return <div className={cn('skeleton-pulse h-[1em] rounded-sm', className)} />
}

export function TextSkeletonLine({ barClassName, className }: { barClassName: string; className?: string }) {
  return (
    <div className={cn('flex h-[1lh] items-center', className)}>
      <TextSkeleton className={barClassName} />
    </div>
  )
}
