import { useMutation } from '@tanstack/react-query'
import { open } from '@tauri-apps/plugin-dialog'
import { ImportIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { AUDIO_EXTENSIONS, type FolderDetail, type ImportCandidate, type Track } from '@/bindings'
import { Button } from '@/components/ui/button'
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader } from '@/components/ui/dialog'
import { toasts } from '@/lib/toasts'
import { commands, unwrap } from '@/lib/ipc'
import { firstLibrarySongMatch } from '@/lib/library-song-matches'

type ConfirmCopy = (name: ImportCandidate['fileName']) => Promise<boolean>

async function importSongs({ folder, tracks }: FolderDetail, confirmCopy: ConfirmCopy) {
  const files = await open({
    multiple: true,
    filters: [{ name: 'Audio', extensions: [...AUDIO_EXTENSIONS] }],
  })
  if (!files?.length) return

  let added: Track[] = []
  let skipped = 0
  let failed = 0
  for (const source of files) {
    try {
      const song = await unwrap(commands.importCandidate(source))
      const match = firstLibrarySongMatch(song, tracks) ?? firstLibrarySongMatch(song, added)
      const copy = (allowCopy: boolean) => unwrap(commands.importSong(folder.path, source, allowCopy))
      let track = match ? null : await copy(false)
      if (track === null) {
        if (!(await confirmCopy(song.fileName))) {
          skipped++
          continue
        }
        track = await copy(true)
      }
      if (track === null) failed++
      else added = [...added, track]
    } catch {
      failed++
    }
  }
  toasts.imported(added.length, skipped, failed)
}

export function ImportSongsButton({ className, ...detail }: FolderDetail & { className?: string }) {
  const [fileName, setFileName] = useState<string | null>(null)
  const answer = useRef<((accepted: boolean) => void) | null>(null)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      answer.current?.(false)
    }
  }, [])
  const confirmCopy: ConfirmCopy = (name) =>
    new Promise((resolve) => {
      if (!mounted.current) return resolve(false)
      answer.current = resolve
      setFileName(name)
    })
  const respond = (accepted: boolean) => {
    answer.current?.(accepted)
    answer.current = null
    setFileName(null)
  }
  const run = useMutation({ mutationFn: () => importSongs(detail, confirmCopy) })
  return (
    <>
      <Button variant="secondary" className={className} aria-haspopup="dialog" disabled={run.isPending} onClick={() => run.mutate()}>
        <ImportIcon />
        Import
      </Button>
      <Dialog open={fileName !== null} onOpenChange={(open) => !open && respond(false)}>
        <DialogContent>
          <DialogHeader heading="Add another copy?" />
          <DialogBody>
            <DialogDescription>
              <span className="font-semibold break-all text-foreground">{fileName}</span> is already in this folder.
            </DialogDescription>
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={() => respond(false)}>No</Button>
            <Button variant="light" onClick={() => respond(true)}>Yes</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
