import { useEffect } from 'react'
import { type SongLink, commands, events } from '@/bindings'
import { useOpenDownloadDialog } from '@/lib/download-dialog-history'
import { reportError } from '@/lib/errors'
import { unwrap } from '@/lib/ipc'
import { firstLibrarySongMatch } from '@/lib/library-song-matches'
import { stopPreviewForPlayback } from '@/lib/preview'
import { queries, queryClient } from '@/lib/query'

export function useDiscordSongLinks() {
  const openDownload = useOpenDownloadDialog()

  useEffect(() => {
    let active = true
    let pending = Promise.resolve()

    async function openSong(song: SongLink) {
      const tracks = await queryClient.fetchQuery(queries.tracks())
      const track = firstLibrarySongMatch(song, tracks)
      if (track !== undefined) {
        await stopPreviewForPlayback()
        await unwrap(commands.playLinkedTrack(track.id))
      } else {
        openDownload({ query: [song.title, ...song.artists].join(' ') }, undefined, true)
        await commands.revealForSongSearch()
      }
    }

    function receive() {
      pending = pending
        .then(async () => {
          if (!active) return
          for (const song of await commands.takeSongLinks()) {
            await openSong(song).catch(reportError)
          }
        })
        .catch(reportError)
    }

    const listening = events.songLinkReceived.listen(receive)
    void listening.then(receive).catch(reportError)
    return () => {
      active = false
      void listening.then((unlisten) => unlisten(), () => undefined)
    }
  }, [openDownload])
}
