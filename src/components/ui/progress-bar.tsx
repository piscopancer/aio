export function ProgressBar({ percent, label }: { percent: number | undefined; label?: string }) {
  return (
    <div
      role={label === undefined ? undefined : 'progressbar'}
      aria-label={label}
      aria-valuenow={label === undefined || percent === undefined ? undefined : Math.floor(percent)}
      className="h-1 overflow-hidden rounded-full bg-foreground/20"
    >
      {percent === undefined ? (
        <div className="h-full w-full bg-primary/50 motion-safe:animate-pulse" />
      ) : (
        <div className="h-full bg-primary transition-[width]" style={{ width: `${percent}%` }} />
      )}
    </div>
  )
}
