import { ArrowRightIcon } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { Marquee } from '@/components/marquee'
import { pageHeaderCoverSize } from '@/components/page-header'
import { Button } from '@/components/ui/button'
import { DialogBody, DialogContent, DialogFooter, DialogHeader } from '@/components/ui/dialog'

const titleCapsuleClass = 'grid min-w-0 items-center rounded-full px-3'

type MergeItem = { title: string; artwork: ReactNode }

export function useMergeTarget<T>(onClose: () => void) {
  const [target, setTarget] = useState<T | null>(null)

  function changeOpen(open: boolean, pending: boolean) {
    if (open || pending) return
    if (target === null) onClose()
    else setTarget(null)
  }

  return { target, setTarget, changeOpen }
}

export function MergeDialogContent({
  title,
  source,
  target,
  pending,
  onMerge,
}: {
  title: string
  source: MergeItem
  target: MergeItem
  pending: boolean
  onMerge: () => void
}) {
  return (
    <DialogContent aria-describedby={undefined} className="max-w-lg">
      <DialogHeader heading={title} />
      <DialogBody>
        <div className="grid w-full max-w-92 gap-y-3 self-center">
          <div
            className="grid max-w-full grid-cols-2 justify-self-center *:w-[120%] *:shadow-lg"
            style={{ width: `calc(${pageHeaderCoverSize} / 0.6)` }}
          >
            {source.artwork}
            {target.artwork}
          </div>
          <div className="grid h-10 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] text-center font-semibold">
            <div className={`${titleCapsuleClass} bg-secondary`}>
              <Marquee className="text-muted-foreground">{source.title}</Marquee>
            </div>
            <div className="grid w-10 place-items-center">
              <ArrowRightIcon aria-hidden="true" className="size-5 text-muted-foreground" />
            </div>
            <div className={`${titleCapsuleClass} bg-accent`}>
              <Marquee>{target.title}</Marquee>
            </div>
          </div>
        </div>
      </DialogBody>
      <DialogFooter cancel={{ disabled: pending }}>
        <Button variant="light" disabled={pending} onClick={onMerge}>
          Merge
        </Button>
      </DialogFooter>
    </DialogContent>
  )
}
