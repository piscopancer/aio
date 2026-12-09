import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { MicVocalIcon, XIcon } from 'lucide-react'
import { type KeyboardEvent, type ReactNode, memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import type { Album, Artist, DownloadView, FoundSong, Genre, Playlist, Track } from '@/bindings'
import { ArtistCounts } from '@/components/count'
import { AlbumCover, Cover } from '@/components/cover'
import { downloadMoreButtonStyle, isActive } from '@/components/downloads-button'
import { FoundSongRow } from '@/components/found-song-row'
import { GenreArtwork } from '@/components/genre-artwork'
import { Hint } from '@/components/hint'
import { PasteDownloadLinkButton, useClipboardDownloadLink } from '@/components/paste-download-link-button'
import { isDownloadLink } from '@/components/service-icon'
import { SongResultSkeletons, songResultLayout } from '@/components/song-result-skeletons'
import { TrackMenu } from '@/components/track-menu'
import { Button } from '@/components/ui/button'
import { ClearButton } from '@/components/ui/clear-button'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { ScrollArea } from '@/components/ui/scroll-area'
import { SearchInput } from '@/components/ui/search-input'
import { Shortcut } from '@/components/ui/shortcut'
import { useDebounced } from '@/lib/debounce'
import { credit, plural } from '@/lib/format'
import { useLibrarySongMatches } from '@/lib/library-song-matches'
import { player, songsContext } from '@/lib/player'
import { stopPreview } from '@/lib/preview'
import { queries } from '@/lib/query'
import { type RecentEntry, clearSearches, forgetSearch, rememberSearch, useRecentSearches } from '@/lib/recent-searches'
import { type SearchResults, indexSearchLyrics, searchLibrary } from '@/lib/search'
import { DOWNLOAD_MORE_KEYS, SEARCH_INPUT_ID, isDownloadMoreShortcut } from '@/lib/shortcuts'
import { cn } from '@/lib/utils'

/** Keys that focus the search, as `useAppShortcuts` handles them. */
export const SEARCH_KEYS = ['Ctrl', 'F'] as const

/** A section of the popover: the matches of one kind, or the recently picked results when the field is empty. */
type LibrarySection = keyof SearchResults | 'recent'
type Section = LibrarySection | 'online'

/** One row of the popover: what it shows and what choosing it does. */
type LibraryRow = {
  key: string
  section: LibrarySection
  entry?: RecentEntry
  cover: ReactNode
  title: string
  subtitle: string
  counts?: ReactNode
  lyricsMatch?: boolean
  activate: () => void
  /** Songs keep their usual right-click menu. */
  wrap?: (row: ReactNode) => ReactNode
}

type Row =
  | LibraryRow
  | {
      key: string
      section: 'online'
      song: FoundSong
      download: DownloadView | undefined
      libraryMatches: readonly Track[]
      activate: () => void
    }

const sectionTitles = {
  songs: 'Songs',
  artists: 'Artists',
  albums: 'Albums',
  playlists: 'Playlists',
  genres: 'Genres',
  recent: 'Recent',
  online: 'Download',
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
  onDownloadSearch,
  onSongLink,
}: {
  onDownloadSearch: (query: string, song?: FoundSong) => void
  onSongLink: (link: string) => void
}) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const anchorRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const downloadButtonRef = useRef<HTMLButtonElement>(null)
  const clipboardLink = useClipboardDownloadLink()
  const updateQuery = (text: string) => {
    setQuery(text)
    setActive(0)
    setOpen(true)
  }
  // matching runs a render behind the keystrokes, so typing stays smooth on a large library
  const finish = useCallback(() => {
    setOpen(false)
    setQuery('')
    inputRef.current?.blur()
  }, [])
  const deferredQuery = useDeferredValue(query)
  const searchText = query.trim()
  const searching = searchText !== ''
  const downloadSearch = (text: string, song?: FoundSong) => {
    setOpen(false)
    inputRef.current?.blur()
    onDownloadSearch(text, song)
  }
  const pasteLink = (link: string) => {
    finish()
    onSongLink(link)
  }
  const handleDownloadShortcut = (event: KeyboardEvent) => {
    if (!open || !searching || !isDownloadMoreShortcut(event.nativeEvent)) return

    event.preventDefault()
    downloadSearch(query)
  }
  const onlineQuery = useDebounced(searchText, 400)
  const local = useRows(deferredQuery, finish, open)
  const localSections = new Map<LibrarySection, { start: number; rows: LibraryRow[] }>()
  for (const [index, row] of local.entries()) {
    const section = localSections.get(row.section)
    if (section) section.rows.push(row)
    else localSections.set(row.section, { start: index, rows: [row] })
  }
  const searchOnline = open && searching && onlineQuery === searchText
  const online = useQuery({ ...queries.downloadSearch(onlineQuery), enabled: searchOnline })
  const { data: downloads = [] } = useQuery(queries.downloads())
  const activeDownloads = new Map(downloads.filter((download) => isActive(download.stage)).map((d) => [d.videoUrl, d]))
  const libraryMatchesFor = useLibrarySongMatches(searchOnline)
  const songResults = useMemo(() => {
    if (!searchOnline || !online.data) return []
    const songs = new Map([...online.data.songs, ...online.data.videos].map((song) => [song.videoUrl, song]))
    return Array.from(songs.values(), (song) => ({ song, libraryMatches: libraryMatchesFor(song) }))
  }, [libraryMatchesFor, online.data, searchOnline])
  const rows: Row[] = [
    ...local,
    ...songResults.map(({ song, libraryMatches }): Row => {
      return {
        key: song.videoUrl,
        section: 'online',
        song,
        libraryMatches,
        activate: () => downloadSearch(onlineQuery, song),
        download: activeDownloads.get(song.videoUrl),
      }
    }),
  ]
  const shown = open
  const renderRow = (row: Row, index: number) => (
    <SearchRow
      key={row.key}
      row={row}
      index={index}
      active={index === Math.min(active, rows.length - 1)}
      onHover={setActive}
      onLocateMatch={finish}
    />
  )

  useEffect(() => (open ? () => stopPreview('search') : undefined), [open])

  useEffect(() => {
    listRef.current?.querySelector('[data-active=true]')?.scrollIntoView({ block: 'nearest' })
  }, [active])

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Tab' && !event.shiftKey && shown && clipboardLink === null) {
      const button =
        listRef.current?.querySelector<HTMLButtonElement>('[data-active=true] [data-song-preview]') ??
        downloadButtonRef.current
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
        <div
          ref={anchorRef}
          className="group/search relative flex w-full max-w-md items-center self-center"
          onKeyDown={handleDownloadShortcut}
        >
          <SearchInput
            ref={inputRef}
            id={SEARCH_INPUT_ID}
            value={query}
            aria-label="Search library"
            onChange={(event) => updateQuery(event.target.value)}
            onFocus={(event) => {
              if (!contentRef.current?.contains(event.relatedTarget)) setActive(0)
              setOpen(true)
            }}
            onKeyDown={onKeyDown}
            onPaste={(event) => {
              const link = event.clipboardData.getData('text').trim()
              if (!isDownloadLink(link)) return
              event.preventDefault()
              pasteLink(link)
            }}
            onBlur={(event) => {
              // Keep results open while a result button or a song's right-click menu has focus.
              const next = event.relatedTarget
              if (
                !contentRef.current?.contains(next) &&
                !anchorRef.current?.contains(next) &&
                !(next instanceof Element && next.closest('[role=menu], [data-library-song-preview]'))
              ) {
                setOpen(false)
              }
            }}
            className={cn(
              'peer focus-visible:border-transparent',
              clipboardLink !== null && (query === '' ? 'pr-44 focus:pr-28' : 'pr-36'),
              clipboardLink === null && (query === '' ? 'pr-24 focus:pr-4' : 'pr-9'),
            )}
          />
          {clipboardLink !== null ? (
            <div className="absolute right-1 flex items-center gap-1">
              {query === '' ? (
                <Shortcut keys={SEARCH_KEYS} className="pointer-events-none group-has-[input:focus]/search:hidden" />
              ) : (
                <ClearButton
                  className="static"
                  onClear={() => {
                    updateQuery('')
                    inputRef.current?.focus()
                  }}
                />
              )}
              <PasteDownloadLinkButton link={clipboardLink} onPaste={pasteLink} />
            </div>
          ) : query === '' ? (
            <Shortcut keys={SEARCH_KEYS} className="pointer-events-none absolute right-3 peer-focus:hidden" />
          ) : (
            <ClearButton onClear={() => updateQuery('')} />
          )}
        </div>
      </PopoverAnchor>
      <PopoverContent
        ref={contentRef}
        align="start"
        // typing goes on in the field while the results are open
        onOpenAutoFocus={(event) => event.preventDefault()}
        // a press on the results leaves the focus in the field, so they stay open until the click lands
        onMouseDown={(event) => event.preventDefault()}
        onKeyDown={(event) => {
          handleDownloadShortcut(event)
          if (event.key !== 'Tab' || !event.shiftKey || !(event.target instanceof Element)) return

          if (event.target === downloadButtonRef.current) {
            event.preventDefault()
            inputRef.current?.focus()
          } else if (event.target.closest('[data-song-preview]')) {
            event.preventDefault()
            const previous = downloadButtonRef.current ?? inputRef.current
            previous?.focus()
          }
        }}
        onInteractOutside={(event) => {
          if (event.target instanceof Node && anchorRef.current?.contains(event.target)) event.preventDefault()
        }}
        className="w-(--radix-popover-trigger-width) p-0"
      >
        <ScrollArea
          className="rounded-[inherit]"
          viewportClassName="max-h-[min(36rem,var(--radix-popover-content-available-height))] scroll-pt-10"
        >
          <div ref={listRef} className="py-2">
            {(local.length > 0 || !searching) && (
              <div role="listbox" aria-label={searching ? 'Search results' : 'Recent searches'}>
                {local.length === 0 ? (
                  <p className="px-5 py-6 text-center text-sm text-muted-foreground">
                    Songs, artists, albums, playlists and genres you open from search show up here
                  </p>
                ) : (
                  Array.from(localSections, ([section, { start, rows: sectionRows }], index) => (
                    <div
                      key={section}
                      role="group"
                      aria-label={sectionTitles[section]}
                      className={cn((searching || index < localSections.size - 1) && 'pb-3')}
                    >
                      <SearchSectionHeading section={section}>
                        {section === 'recent' && (
                          <button
                            type="button"
                            onClick={clearSearches}
                            className="cursor-pointer text-xs font-semibold text-muted-foreground hover:text-foreground"
                          >
                            Clear
                          </button>
                        )}
                      </SearchSectionHeading>
                      <div className="px-2">{sectionRows.map((row, index) => renderRow(row, start + index))}</div>
                    </div>
                  ))
                )}
              </div>
            )}
            {searching && (
              <div>
                <SearchSectionHeading section="online" className="pr-2">
                  <Hint keys={DOWNLOAD_MORE_KEYS}>
                    <Button
                      ref={downloadButtonRef}
                      type="button"
                      {...downloadMoreButtonStyle}
                      aria-keyshortcuts={`Control+${DOWNLOAD_MORE_KEYS[1]}`}
                      onClick={() => downloadSearch(query)}
                    >
                      Download more
                    </Button>
                  </Hint>
                </SearchSectionHeading>
                {songResults.length > 0 ? (
                  <div role="listbox" aria-label={sectionTitles.online} className="px-2">
                    {rows.slice(local.length).map((row, index) => renderRow(row, local.length + index))}
                  </div>
                ) : !searchOnline || online.isPending ? (
                  <div className="px-2">
                    <SongResultSkeletons compact />
                  </div>
                ) : (
                  <p role="status" className="px-5 py-4 text-center text-sm text-muted-foreground">
                    {online.isError ? `YouTube Music: ${online.error.message}` : 'No results on YouTube Music'}
                  </p>
                )}
              </div>
            )}
          </div>
        </ScrollArea>
      </PopoverContent>
    </Popover>
  )
}

function SearchSectionHeading({
  section,
  children,
  className,
}: {
  section: Section
  children?: ReactNode
  className?: string
}) {
  return (
    <div className={cn('sticky top-0 z-20 flex items-center justify-between gap-2 bg-popover px-4 py-1', className)}>
      <h3 className="text-sm font-semibold text-muted-foreground">{sectionTitles[section]}</h3>
      {children}
    </div>
  )
}

/** One result, memoized so moving the highlight only renders rows whose own result or highlight changed. */
const SearchRow = memo(function SearchRow({
  row,
  index,
  active,
  onHover,
  onLocateMatch,
}: {
  row: Row
  index: number
  active: boolean
  onHover: (index: number) => void
  onLocateMatch: () => void
}) {
  const recent = row.section === 'recent' ? row.entry : undefined
  const item = row.section === 'online' ? (
    <FoundSongRow
      compact
      active={active}
      onHover={() => onHover(index)}
      song={row.song}
      download={row.download}
      libraryMatches={row.libraryMatches}
      onLocateMatch={onLocateMatch}
      onPick={row.activate}
    />
  ) : (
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
        {row.counts ??
          (row.subtitle !== '' && (
            <span className={cn(songResultLayout.subtitle, 'truncate text-muted-foreground')}>{row.subtitle}</span>
          ))}
      </div>
      {row.lyricsMatch && (
        <Hint label="Lyrics match">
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
    </div>
  )
  return row.section === 'online' || row.wrap === undefined ? item : row.wrap(item)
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
      songs: (track: Track, section: LibrarySection, lyricsMatch = false): LibraryRow => {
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
      artists: (artist: Artist, section: LibrarySection): LibraryRow => {
        const entry = { kind: 'artists', id: artist.id } as const
        return {
          key: `${section}:artist:${artist.id}`,
          section,
          entry,
          cover: <Cover src={artist.cover} kind="artist" />,
          title: artist.name,
          subtitle: plural(artist.trackCount, 'song'),
          counts: section === 'artists' ? <ArtistCounts artist={artist} /> : undefined,
          activate: choose(entry, () => navigate({ to: '/artists/$artistId', params: { artistId: artist.id } })),
        }
      },
      albums: (album: Album, section: LibrarySection): LibraryRow => {
        const entry = { kind: 'albums', id: album.id } as const
        return {
          key: `${section}:album:${album.id}`,
          section,
          entry,
          cover: <AlbumCover src={album.cover} albumId={album.id} />,
          title: album.title,
          subtitle: [credit(album.artists), album.year].filter((part) => part !== null && part !== '').join(' • '),
          activate: choose(entry, () => navigate({ to: '/albums/$albumId', params: { albumId: album.id } })),
        }
      },
      playlists: (playlist: Playlist, section: LibrarySection): LibraryRow => {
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
      genres: (genre: Genre, section: LibrarySection): LibraryRow => {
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
    return recent.flatMap((entry): LibraryRow[] => {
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
