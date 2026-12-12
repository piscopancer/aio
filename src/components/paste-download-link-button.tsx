import { useQuery } from '@tanstack/react-query'
import { ClipboardIcon } from 'lucide-react'
import type { ClipboardEvent } from 'react'
import { ServiceIcon, linkService, readDownloadLink } from '@/components/service-icon'
import { Button } from '@/components/ui/button'
import { queries } from '@/lib/query'

const CLIPBOARD_POLL_MS = 1000

export function useClipboardDownloadLink(enabled = true) {
  const { data: text = null } = useQuery({ ...queries.clipboardText(), enabled, refetchInterval: CLIPBOARD_POLL_MS })
  return readDownloadLink(text)
}

export function pasteDownloadLink(event: ClipboardEvent, onPaste: (link: string) => void) {
  const link = readDownloadLink(event.clipboardData.getData('text'))
  if (link === null) return
  event.preventDefault()
  onPaste(link)
}

export function PasteDownloadLinkButton({ link, onPaste }: { link: string | null; onPaste: (link: string) => void }) {
  const service = link === null ? null : linkService(link)
  return (
    <Button
      type="button"
      variant="secondary"
      className="h-8 px-4 font-normal"
      disabled={link === null}
      onClick={() => link !== null && onPaste(link)}
    >
      {service === null ? <ClipboardIcon /> : <ServiceIcon service={service} className="size-4" />}
      Paste
    </Button>
  )
}
