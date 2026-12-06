import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { MicVocalIcon, XIcon } from 'lucide-react'
import { type KeyboardEvent, type ReactNode, memo, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import type { Album, Artist, FoundSong, Genre, Playlist, Track } from '@/bindings'
import { Cover, SourceCover } from '@/components/cover'
import { isActive } from '@/components/downloads-button'
import { GenreArtwork } from '@/components/genre-artwork'
import { Hint } from '@/components/hint'
import { isSongLink } from '@/components/service-icon'
import { SongDownloadButton } from '@/components/song-download-button'
import { SongResultSkeletons, songResultLayout } from '@/components/song-result-skeletons'
import { TrackMenu } from '@/components/track-menu'
import { Button } from '@/components/ui/button'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { ScrollArea } from '@/components/ui/scroll-area'
import { SearchInput } from '@/components/ui/search-input'
import { Shortcut } from '@/components/ui/shortcut'
import { useDebounced } from '@/lib/debounce'
import { credit, plural } from '@/lib/format'
import { player, songsContext } from '@/lib/player'
import { queries } from '@/lib/query'
import { type RecentEntry, clearSearches, forgetSearch, rememberSearch, useRecentSearches } from '@/lib/recent-searches'
import { type SearchResults, indexSearchLyrics, searchLibrary } from '@/lib/search'
import { cn } from '@/lib/utils'

/** Id of the search field, which Ctrl+F focuses from anywhere. */
export const SEARCH_INPUT_ID = 'library-search'

/** Keys that focus the search, as `useAppShortcuts` handles them. */
export const SEARCH_KEYS = ['Ctrl', 'F'] as const

/** A section of the popover: the matches of one kind, or the recently picked results when the field is empty. */
type Section = keyof SearchResults | 'recent' | 'online'

/** One row of the popover: what it shows and what choosing it does. */
type Row = {
  key: string
  section: Section
  entry?: RecentEntry
  cover: ReactNode
  title: string
  subtitle: string
  lyricsMatch?: boolean
  activate: () => void
  downloadButton?: ReactNode
  /** Songs keep their usual right-click menu. */
  wrap?: (row: ReactNode) => ReactNode
}

const sectionTitles = {
  songs: 'Songs',
  artists: 'Artists',
  albums: 'Albums',
  playlists: 'Playlists',
  genres: 'Genres',
  recent: 'Recent',
  online: 'YouTube Music',
} as const satisfies Record<Section, string>

/** Kind of a row in the recent list, where kinds are mixed. */
const kindLabels = {
  songs: 'Song',
  artists: 'Artist',
  albums: 'Album',
  playlists: 'Playlist',
  genres: 'Genre',
} as const satisfies Record<RecentEntry['kind'], string>

/** Library search in the toolbar; as you type, the best matches of each kind open in a popover under the field, and an empty field shows the results picked recently. */
export function Search({
  onOnlineSong,
  onSongLink,
}: {
  onOnlineSong: (query: string, song: FoundSong) => void
  onSongLink: (link: string) => void
}) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const anchorRef = useRef<HTMLLabelElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  // matching runs a render behind the keystrokes, so typing stays smooth on a large library
  const finish = () => {
    setOpen(false)
    setQuery('')
    inputRef.current?.blur()
  }
  const deferredQuery = useDeferredValue(query)
  const searchText = query.trim()
  const searching = searchText !== ''
  const onlineQuery = useDebounced(searchText, 400)
  const local = useRows(deferredQuery, finish, open)
  const searchOnline = open && searching && onlineQuery === searchText
  const online = useQuery({ ...queries.downloadSearch(onlineQuery), enabled: searchOnline })
  const { data: downloads = [] } = useQuery(queries.downloads())
  const activeDownloads = new Map(downloads.filter((download) => isActive(download.stage)).map((d) => [d.videoUrl, d]))
  const songs = searchOnline && online.data ? [...online.data.songs, ...online.data.videos] : []
  const rows: Row[] = [
    ...local,
    ...Array.from(new Map(songs.map((song) => [song.videoUrl, song])).values(), (song): Row => {
      const activate = () => {
        setOpen(false)
        inputRef.current?.blur()
        onOnlineSong(onlineQuery, song)
      }
      return {
        key: song.videoUrl,
        section: 'online',
        cover: (
          <SourceCover
            source={song.cover && { kind: 'web', url: song.cover.thumb }}
            className={songResultLayout.compactCover}
          />
        ),
        title: song.title,
        subtitle: song.artists.join(', '),
        activate,
        downloadButton: <SongDownloadButton song={song} download={activeDownloads.get(song.videoUrl)} />,
      }
    }),
  ]
  const shown = open

  useEffect(() => {
    listRef.current?.querySelector('[data-active=true]')?.scrollIntoView({ block: 'nearest' })
  }, [active])

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Tab' && !event.shiftKey && shown) {
      const button = listRef.current?.querySelector<HTMLButtonElement>('[data-active=true] [data-song-download]')
      if (button) {
        event.preventDefault()
        button.focus()
        return
      }
    }
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key]
    if (step !== undefined && rows.length > 0) {
      event.preventDefault()
      setOpen(true)
      setActive((index) => (Math.min(index, rows.length - 1) + step + rows.length) % rows.length)
    } else if (event.key === 'Enter') {
      rows[Math.min(active, rows.length - 1)]?.activate()
    } else if (event.key === 'Escape') {
      if (shown) setOpen(false)
      else inputRef.current?.blur()
    }
  }

  return (
    <Popover open={shown} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <label ref={anchorRef} className="relative flex w-full max-w-md items-center self-center">
          <SearchInput
            ref={inputRef}
            id={SEARCH_INPUT_ID}
            value={query}
            aria-label="Search library"
            onChange={(event) => {
              setQuery(event.target.value)
              setActive(0)
              setOpen(true)
            }}
            onFocus={(event) => {
              if (!contentRef.current?.contains(event.relatedTarget)) setActive(0)
              setOpen(true)
            }}
            onKeyDown={onKeyDown}
            onPaste={(event) => {
              const link = event.clipboardData.getData('text').trim()
              if (!isSongLink(link)) return
              event.preventDefault()
              finish()
              onSongLink(link)
            }}
            onBlur={(event) => {
              // Keep results open while a result button or a song's right-click menu has focus.
              const next = event.relatedTarget
              if (!contentRef.current?.contains(next) && !(next instanceof Element && next.closest('[role=menu]'))) {
                setOpen(false)
              }
            }}
            className="peer pr-24 focus:pr-4"
          />
          <Shortcut keys={SEARCH_KEYS} className="pointer-events-none absolute right-3 peer-focus:hidden" />
        </label>
      </PopoverAnchor>
      <PopoverContent
        ref={contentRef}
        align="start"
        // typing goes on in the field while the results are open
        onOpenAutoFocus={(event) => event.preventDefault()}
        // a press on the results leaves the focus in the field, so they stay open until the click lands
        onMouseDown={(event) => event.preventDefault()}
        onKeyDown={(event) => {
          if (
            event.key === 'Tab' &&
            event.shiftKey &&
            event.target instanceof Element &&
            event.target.closest('[data-song-download]')
          ) {
            event.preventDefault()
            inputRef.current?.focus()
          }
        }}
        onInteractOutside={(event) => {
          if (event.target instanceof Node && anchorRef.current?.contains(event.target)) event.preventDefault()
        }}
        className="w-(--radix-popover-trigger-width) p-0"
      >
        <ScrollArea className="rounded-[inherit]" viewportClassName="max-h-[min(36rem,calc(100dvh-6rem))] p-2">
          <div ref={listRef} role="listbox" aria-label={searching ? 'Search results' : 'Recent searches'}>
            {rows.length === 0 && !searching ? (
              <p className="px-3 py-6 text-center text-sm text-muted-foreground">
                Songs, artists, albums, playlists and genres you open from search show up here
              </p>
            ) : (
              rows.map((row, index) => (
                <SearchRow
                  key={row.key}
                  row={row}
                  index={index}
                  active={index === Math.min(active, rows.length - 1)}
                  opensSection={rows[index - 1]?.section !== row.section}
                  onHover={setActive}
                />
              ))
            )}
          </div>
          {searching && songs.length === 0 &&
            (!searchOnline || online.isPending ? (
              <div>
                <h3
                  className={cn(
                    'px-2 pb-1 text-xs font-semibold text-muted-foreground uppercase',
                    rows.length > 0 && 'pt-3',
                  )}
                >
                  {sectionTitles.online}
                </h3>
                <SongResultSkeletons compact />
              </div>
            ) : (
              <p role="status" className="px-3 py-4 text-center text-sm text-muted-foreground">
                {online.isError ? `YouTube Music: ${online.error.message}` : 'No results on YouTube Music'}
              </p>
            ))}
        </ScrollArea>
      </PopoverContent>
    </Popover>
  )
}

/** One result with the section title above it when it opens a section; memoized, so moving the highlight or typing renders only the rows whose own result or highlight changed. */
const SearchRow = memo(function SearchRow({
  row,
  index,
  active,
  opensSection,
  onHover,
}: {
  row: Row
  index: number
  active: boolean
  opensSection: boolean
  onHover: (index: number) => void
}) {
  const recent = row.section === 'recent' ? row.entry : undefined
  const item = (
    <div
      role="option"
      aria-selected={active}
      data-active={active}
      onMouseMove={() => onHover(index)}
      onClick={row.activate}
      className={cn(songResultLayout.compactRow, 'group cursor-pointer rounded-md data-[active=true]:bg-foreground/10')}
    >
      <div className={cn(songResultLayout.compactCover, 'shrink-0 *:size-full')}>{row.cover}</div>
      <div className={songResultLayout.text}>
        <span className={cn(songResultLayout.title, 'truncate')}>{row.title}</span>
        {row.subtitle !== '' && (
          <span className={cn(songResultLayout.subtitle, 'truncate text-muted-foreground')}>{row.subtitle}</span>
        )}
      </div>
      {row.lyricsMatch && (
        <Hint label="Lyrics">
          <span className="flex size-8 shrink-0 items-center justify-center text-muted-foreground">
            <MicVocalIcon aria-hidden="true" className="size-4" />
            <span className="sr-only">Lyrics match</span>
          </span>
        </Hint>
      )}
      {recent && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Remove ${row.title} from recent searches`}
          className="opacity-0 group-hover:opacity-100 group-data-[active=true]:opacity-100"
          onClick={(event) => {
            event.stopPropagation()
            forgetSearch(recent)
          }}
        >
          <XIcon />
        </Button>
      )}
      {row.downloadButton}
    </div>
  )
  return (
    <div>
      {opensSection && (
        <div className={cn('flex items-center justify-between px-2 pb-1', index > 0 && 'pt-3')}>
          <h3 className="text-xs font-semibold text-muted-foreground uppercase">{sectionTitles[row.section]}</h3>
          {recent && (
            <button
              type="button"
              onClick={clearSearches}
              className="cursor-pointer text-xs font-semibold text-muted-foreground hover:text-foreground"
            >
              Clear
            </button>
          )}
        </div>
      )}
      {row.wrap === undefined ? item : row.wrap(item)}
    </div>
  )
})

/** Rows of the popover: matches of the query in section order, or the recent picks that still exist when the query is empty; choosing a row remembers it, then runs `done`. */
function useRows(query: string, done: () => void, open: boolean) {
  const navigate = useNavigate()
  const recent = useRecentSearches((state) => state.entries)
  const { data: tracks = [] } = useQuery(queries.tracks())
  const { data: albums = [] } = useQuery(queries.albums())
  const { data: artists = [] } = useQuery(queries.artists())
  const { data: playlists = [] } = useQuery(queries.playlists())
  const { data: genres = [] } = useQuery(queries.genres())
  const { data: lyrics } = useQuery({ ...queries.searchLyrics(), enabled: open })
  const lyricsIndex = useMemo(() => (lyrics === undefined ? undefined : indexSearchLyrics(lyrics)), [lyrics])

  // the compiler leaves these rows unmemoized, and fresh rows on every keystroke or highlight move would render every `SearchRow` again
  return useMemo(() => {
    const choose = (entry: RecentEntry, action: () => unknown) => () => {
      rememberSearch(entry)
      void action()
      done()
    }
    const builders = {
      songs: (track: Track, section: Section, lyricsMatch = false): Row => {
        const entry = { kind: 'songs', id: track.id } as const
        return {
          key: `${section}:song:${track.id}`,
          section,
          entry,
          cover: <Cover src={track.cover} kind="track" className="rounded-sm" />,
          title: track.title,
          subtitle: credit(track.artists),
          lyricsMatch,
          activate: choose(entry, () => player.play(songsContext, track.id)),
          wrap: (row) => (
            <TrackMenu track={track} context={songsContext}>
              {row}
            </TrackMenu>
          ),
        }
      },
      artists: (artist: Artist, section: Section): Row => {
        const entry = { kind: 'artists', id: artist.id } as const
        return {
          key: `${section}:artist:${artist.id}`,
          section,
          entry,
          cover: <Cover src={artist.cover} kind="artist" />,
          title: artist.name,
          subtitle: plural(artist.trackCount, 'song'),
          activate: choose(entry, () => navigate({ to: '/artists/$artistId', params: { artistId: artist.id } })),
        }
      },
      albums: (album: Album, section: Section): Row => {
        const entry = { kind: 'albums', id: album.id } as const
        return {
          key: `${section}:album:${album.id}`,
          section,
          entry,
          cover: <Cover src={album.cover} kind="album" className="rounded-sm" />,
          title: album.title,
          subtitle: [credit(album.artists), album.year].filter((part) => part !== null && part !== '').join(' • '),
          activate: choose(entry, () => navigate({ to: '/albums/$albumId', params: { albumId: album.id } })),
        }
      },
      playlists: (playlist: Playlist, section: Section): Row => {
        const entry = { kind: 'playlists', id: playlist.id } as const
        return {
          key: `${section}:playlist:${playlist.id}`,
          section,
          entry,
          cover: <Cover src={playlist.cover} kind="playlist" className="rounded-sm" />,
          title: playlist.name,
          subtitle: plural(playlist.trackCount, 'song'),
          activate: choose(entry, () =>
            navigate({ to: '/playlists/$playlistId', params: { playlistId: playlist.id } }),
          ),
        }
      },
      genres: (genre: Genre, section: Section): Row => {
        const entry = { kind: 'genres', name: genre.name } as const
        return {
          key: `${section}:genre:${genre.name}`,
          section,
          entry,
          cover: <GenreArtwork covers={genre.covers} />,
          title: genre.name,
          subtitle: plural(genre.trackCount, 'song'),
          activate: choose(entry, () => navigate({ to: '/genres/$genreName', params: { genreName: genre.name } })),
        }
      },
    }

    const results = searchLibrary(query, { tracks, albums, artists, playlists, genres }, lyricsIndex)
    if (results !== null) {
      return [
        ...results.songs.map(({ track, lyricsMatch }) => builders.songs(track, 'songs', lyricsMatch)),
        ...results.artists.map((artist) => builders.artists(artist, 'artists')),
        ...results.albums.map((album) => builders.albums(album, 'albums')),
        ...results.playlists.map((playlist) => builders.playlists(playlist, 'playlists')),
        ...results.genres.map((genre) => builders.genres(genre, 'genres')),
      ]
    }

    // a picked item may have left the library since; it is skipped until it is picked again
    return recent.flatMap((entry): Row[] => {
      const row = (() => {
        switch (entry.kind) {
          case 'songs': {
            const track = tracks.find((item) => item.id === entry.id)
            return track && builders.songs(track, 'recent')
          }
          case 'artists': {
            const artist = artists.find((item) => item.id === entry.id)
            return artist && builders.artists(artist, 'recent')
          }
          case 'albums': {
            const album = albums.find((item) => item.id === entry.id)
            return album && builders.albums(album, 'recent')
          }
          case 'playlists': {
            const playlist = playlists.find((item) => item.id === entry.id)
            return playlist && builders.playlists(playlist, 'recent')
          }
          case 'genres': {
            const genre = genres.find(({ name }) => name === entry.name)
            return genre && builders.genres(genre, 'recent')
          }
          default:
            return entry satisfies never
        }
      })()
      if (row === undefined) return []
      const subtitle = [kindLabels[entry.kind], row.subtitle].filter((part) => part !== '').join(' • ')
      return [{ ...row, subtitle }]
    })
  }, [query, recent, tracks, albums, artists, playlists, genres, lyricsIndex, navigate, done])
}
