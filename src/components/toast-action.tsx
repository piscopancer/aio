import { ExternalLinkIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'

export function ToastAction({ label, onOpen, locateDownload }: {
  label: string
  onOpen: (() => void) | undefined
  locateDownload?: boolean
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      data-locate-download={locateDownload || undefined}
      className="-my-2 ml-auto self-center after:absolute after:inset-y-0 after:right-0 after:w-[calc(3rem+6px)] data-[locate-download]:pointer-events-auto"
      aria-label={label}
      disabled={!onOpen}
      onClick={onOpen}
    >
      <ExternalLinkIcon />
    </Button>
  )
}
