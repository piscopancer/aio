import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { type LucideIcon, MicVocalIcon, TagsIcon } from 'lucide-react'
import { type ComponentProps, type KeyboardEvent, type ReactNode, memo, useCallback, useDeferredValue, useMemo, useRef, useState } from 'react'
import type { Album, Artist, FoundSong, Genre, PlaybackContext, Playlist, Track } from '@/bindings'
import { ArtistLinkList } from '@/components/artist-menu'
import { ChipRemoveButton } from '@/components/chip-label'
import { ArtistCounts, Count, Counts } from '@/components/count'
import { AlbumCover, Cover, PlaylistArtwork, coverIcons } from '@/components/cover'
// import { CompactDownloadMoreButton } from '@/components/downloads-button'
import { FoundSongRow } from '@/components/found-song-row'
import { GenreArtwork } from '@/components/genre-artwork'
import { Hint } from '@/components/hint'
import { OverlayBadge } from '@/components/overlay-badge'
import { PasteDownloadLinkButton, pasteDownloadLink, useClipboardDownloadLink } from '@/components/paste-download-link-button'
import { PlayButton } from '@/components/play-button'
import { isPlaylistLink, isSpotifyProfileLink, linkService } from '@/components/service-icon'
import { /* SongResultSkeletons, */ songResultLayout } from '@/components/song-result-skeletons'
import { TrackMenu } from '@/components/track-menu'
import { ClearButton } from '@/components/ui/clear-button'
import { Popover, PopoverAnchor, PopoverContent, fieldPopoverProps } from '@/components/ui/popover'
import { ScrollArea } from '@/components/ui/scroll-area'
import { SearchInput } from '@/components/ui/search-input'
import { Shortcut } from '@/components/ui/shortcut'
import { useActiveOptionList } from '@/lib/active-option'
import { useDebounced } from '@/lib/debounce'
import { useLibrarySongMatches } from '@/lib/library-song-matches'
import { contextLink, trackLocationContext, useLocateTrack } from '@/lib/locate'
import { songsContext } from '@/lib/player'
import { OnlineLocation } from '@/components/online-playback'
import { queries } from '@/lib/query'
import { type RecentEntry, clearSearches, forgetSearch, rememberSearch, useRecentSearches } from '@/lib/recent-searches'
import { type SearchResults, indexSearchLyrics, searchLibrary } from '@/lib/search'
import { /* DOWNLOAD_MORE_KEYS, */ SEARCH_INPUT_ID, SEARCH_KEYS, isDownloadMoreShortcut } from '@/lib/shortcuts'
import { cn } from '@/lib/utils'

/** A section of the popover: the matches of one kind, or the recently picked results when the field is empty. */
type LibrarySection = keyof SearchResults | 'recent'
type Section = LibrarySection | 'online'

/** One row of the popover: what it shows and what choosing it does. */
type LibraryRow = {
  key: string
  section: LibrarySection
  entry: RecentEntry
  context: PlaybackContext
  finish: () => void
  cover: ReactNode
  coverBadge: LucideIcon | null
  title: string
  subtitle: ReactNode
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

const noLibraryResults: never[] = []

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
  // const downloadButtonRef = useRef<HTMLButtonElement>(null)
  const clipboardLink = useClipboardDownloadLink()
  const updateQuery = (text: string) => {
    setQuery(text)
    setActive(0)
    setOpen(true)
  }
  const finish = useCallback(() => {
    setOpen(false)
    setQuery('')
    inputRef.current?.blur()
  }, [])
  // matching runs a render behind the keystrokes, so typing stays smooth on a large library
  const deferredQuery = useDeferredValue(query)
  const searchText = query.trim()
  const searching = searchText !== ''
  const spotifyCollectionLink =
    isSpotifyProfileLink(searchText) || (linkService(searchText) === 'spotify' && isPlaylistLink(searchText))
  const openLink = (link: string) => {
    finish()
    onSongLink(link)
  }
  const downloadSearch = (text: string, song?: FoundSong) => {
    if (song === undefined && spotifyCollectionLink) {
      openLink(searchText)
      return
    }
    setOpen(false)
    inputRef.current?.blur()
    onDownloadSearch(text, song)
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
  const { data: disabledSources } = useQuery({ ...queries.disabledSources(), enabled: open && searching })
  const searchOnline = open && searching && linkService(searchText) === null
    && onlineQuery === searchText && disabledSources?.includes('youtubeMusic') === false
  const online = useQuery({ ...queries.downloadSearch(onlineQuery), enabled: searchOnline })
  const libraryMatchesFor = useLibrarySongMatches(searchOnline && online.data !== undefined)
  const songResults = useMemo(() => {
    if (!searchOnline || !online.data) return []
    const songs = new Map([...online.data.songs, ...online.data.videos].map((song) => [song.videoUrl, song]))
    return Array.from(songs.values(), (song): Extract<Row, { section: 'online' }> => ({
      key: song.videoUrl,
      section: 'online',
      song,
      libraryMatches: libraryMatchesFor(song),
      activate: () => downloadSearch(onlineQuery, song),
    }))
  }, [downloadSearch, libraryMatchesFor, online.data, onlineQuery, searchOnline])
  const rows: Row[] = [...local, ...songResults]

  const shown = open && (!searching || rows.length > 0)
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


  const listRef = useActiveOptionList(active)

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    /*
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
    */
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key]
    if (step !== undefined && rows.length > 0) {
      event.preventDefault()
      setOpen(true)
      setActive((index) => (Math.min(index, rows.length - 1) + step + rows.length) % rows.length)
    } else if (event.key === 'Enter') {
      if (spotifyCollectionLink) {
        event.preventDefault()
        openLink(searchText)
      } else {
        rows[Math.min(active, rows.length - 1)]?.activate()
      }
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
            onPaste={(event) => pasteDownloadLink(event, openLink)}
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
              'focus-visible:border-transparent',
              clipboardLink !== null && (query === '' ? 'pr-44 focus:pr-28' : 'pr-52 focus:pr-36'),
              clipboardLink === null && (query === '' ? 'pr-24 focus:pr-4' : 'pr-28 focus:pr-9'),
            )}
          />
          <div
            className={cn(
              'pointer-events-none absolute flex items-center gap-1 [&_button]:pointer-events-auto',
              clipboardLink !== null ? 'right-1' : query === '' ? 'right-3' : 'right-1.5',
            )}
          >
            <Shortcut keys={SEARCH_KEYS} className="group-has-[input:focus]/search:hidden" />
            {query !== '' && (
              <ClearButton
                className="static"
                onClear={() => {
                  updateQuery('')
                  inputRef.current?.focus()
                }}
              />
            )}
            {clipboardLink !== null && <PasteDownloadLinkButton link={clipboardLink} onPaste={openLink} />}
          </div>
        </div>
      </PopoverAnchor>
      <PopoverContent
        {...fieldPopoverProps(anchorRef, 'bg-card p-0')}
        ref={contentRef}
        // a press on the results leaves the focus in the field, so they stay open until the click lands
        onMouseDown={(event) => event.preventDefault()}
        onKeyDown={(event) => {
          handleDownloadShortcut(event)
          /*
          if (event.key !== 'Tab' || !event.shiftKey || !(event.target instanceof Element)) return

          if (event.target === downloadButtonRef.current) {
            event.preventDefault()
            inputRef.current?.focus()
          } else if (event.target.closest('[data-song-preview]')) {
            event.preventDefault()
            const previous = downloadButtonRef.current ?? inputRef.current
            previous?.focus()
          }
          */
        }}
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
                      className={cn(index < localSections.size - 1 && 'pb-3')}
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
            {songResults.length > 0 && (
              <OnlineLocation.Provider value={{ query: onlineQuery, source: 'youtubeMusic', tab: 'songs', playlist: null, target: null }}>
                <SearchSectionHeading section="online" />
                <div role="listbox" aria-label={sectionTitles.online} className="px-2">
                  {songResults.map((row, index) => renderRow(row, local.length + index))}
                </div>
              </OnlineLocation.Provider>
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
    <div className={cn('sticky top-0 z-20 flex items-center justify-between gap-2 bg-card px-4 py-1', className)}>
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
  const KindIcon = row.section === 'recent' && row.coverBadge
  const item = row.section === 'online' ? (
    <FoundSongRow
      compact
      active={active}
      onHover={() => onHover(index)}
      song={row.song}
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
      <div className={cn(songResultLayout.compactCover, 'relative shrink-0 [&>*:first-child]:size-full')}>
        {row.cover}
        <PlayButton
          look="ghost"
          context={row.context}
          trackId={row.entry.kind === 'songs' ? row.entry.id : undefined}
          onToggle={row.finish}
          className={cn(
            'absolute inset-0 size-full bg-black/50 text-white opacity-0 transition-opacity hover:bg-black/50 hover:opacity-100 focus-visible:opacity-100 [&_svg]:size-5',
            (row.entry.kind === 'songs' || row.entry.kind === 'playlists') && 'rounded-sm',
            row.entry.kind === 'genres' && 'rounded-md',
          )}
        />
        {KindIcon && (
          <OverlayBadge layout="icon" aria-hidden="true" className="-right-1 -bottom-1 size-4">
            <KindIcon className="size-3" />
          </OverlayBadge>
        )}
        {recent && <span className="sr-only">{kindLabels[recent.kind]}</span>}
      </div>
      <div className={songResultLayout.text}>
        <span className={cn(songResultLayout.title, 'truncate')}>{row.title}</span>
        {row.subtitle}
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
        <ChipRemoveButton
          aria-label={`Remove ${row.title} from recent searches`}
          className="opacity-0 group-hover:opacity-100 group-data-[active=true]:opacity-100"
          onClick={(event) => {
            event.stopPropagation()
            forgetSearch(recent)
          }}
        />
      )}
    </div>
  )
  return row.section === 'online' || row.wrap === undefined ? item : row.wrap(item)
})

function collectionSubtitle({ trackCount }: Pick<Playlist | Genre, 'trackCount'>) {
  return (
    <Counts>
      <Count kind="songs" value={trackCount} />
    </Counts>
  )
}

/** Rows of the popover: matches of the query in section order, or the recent picks that still exist when the query is empty; choosing a row remembers it, then runs `done`. */
function useRows(query: string, done: () => void, open: boolean) {
  const navigate = useNavigate()
  const locate = useLocateTrack()
  const { data: folders = noLibraryResults } = useQuery(queries.folders())
  const recent = useRecentSearches((state) => state.entries)
  const { data: tracks = noLibraryResults } = useQuery(queries.tracks())
  const { data: albums = noLibraryResults } = useQuery(queries.albums())
  const { data: artists = noLibraryResults } = useQuery(queries.artists())
  const { data: playlists = noLibraryResults } = useQuery(queries.playlists())
  const { data: genres = noLibraryResults } = useQuery(queries.genres())
  const { data: lyrics } = useQuery({ ...queries.searchLyrics(), enabled: open })
  const lyricsIndex = useMemo(() => (lyrics === undefined ? undefined : indexSearchLyrics(lyrics)), [lyrics])

  // the compiler leaves these rows unmemoized, and fresh rows on every keystroke or highlight move would render every `SearchRow` again
  return useMemo(() => {
    const finishSearch = (entry: RecentEntry) => {
      rememberSearch(entry)
      done()
    }
    const onArtistNavigate: ComponentProps<typeof ArtistLinkList>['onNavigate'] = (event, id) => {
      event.stopPropagation()
      finishSearch({ kind: 'artists', id })
    }
    const artistSubtitle = (credits: ComponentProps<typeof ArtistLinkList>['artists']) =>
      credits.length > 0 && (
        <span className={cn(songResultLayout.subtitle, 'truncate text-muted-foreground')}>
          <ArtistLinkList artists={credits} onNavigate={onArtistNavigate} />
        </span>
      )
    const libraryRow = (
      entry: RecentEntry,
      section: LibrarySection,
      { context, ...details }: Omit<LibraryRow, 'key' | 'section' | 'entry' | 'finish' | 'activate'>,
      openItem: LibraryRow['activate'] = () => void navigate(contextLink(context)),
    ): LibraryRow => {
      const kind = kindLabels[entry.kind]
      const id = entry.kind === 'genres' ? entry.name : entry.id
      const finish = () => finishSearch(entry)
      return {
        key: `${section}:${kind.toLowerCase()}:${id}`,
        section,
        entry,
        context,
        finish,
        ...details,
        activate: () => {
          openItem()
          finish()
        },
      }
    }
    const builders = {
      songs: (track: Track, section: LibrarySection, lyricsMatch = false) =>
        libraryRow({ kind: 'songs', id: track.id }, section, {
          cover: <Cover src={track.cover} kind="track" className="rounded-sm" />,
          coverBadge: track.cover === null ? null : coverIcons.track,
          title: track.title,
          subtitle: artistSubtitle(track.artists),
          lyricsMatch,
          context: songsContext,
          wrap: (row) => (
            <TrackMenu track={track} context={songsContext}>
              {row}
            </TrackMenu>
          ),
        }, () => locate(trackLocationContext(track, folders), track.id)),
      artists: (artist: Artist, section: LibrarySection) =>
        libraryRow({ kind: 'artists', id: artist.id }, section, {
          cover: <Cover src={artist.cover} kind="artist" />,
          coverBadge: artist.cover === null ? null : coverIcons.artist,
          title: artist.name,
          subtitle: <ArtistCounts artist={artist} />,
          context: { kind: 'artist', id: artist.id },
        }),
      albums: (album: Album, section: LibrarySection) =>
        libraryRow({ kind: 'albums', id: album.id }, section, {
          cover: <AlbumCover src={album.cover} albumId={album.id} />,
          coverBadge: coverIcons.album,
          title: album.title,
          subtitle: artistSubtitle(album.artists),
          context: { kind: 'album', id: album.id },
        }),
      playlists: (playlist: Playlist, section: LibrarySection) =>
        libraryRow({ kind: 'playlists', id: playlist.id }, section, {
          cover: <PlaylistArtwork playlist={playlist} className="rounded-sm" />,
          coverBadge: playlist.ownCover !== null || playlist.songCovers.length > 0 ? coverIcons.playlist : null,
          title: playlist.name,
          subtitle: collectionSubtitle(playlist),
          context: { kind: 'playlist', id: playlist.id },
        }),
      genres: (genre: Genre, section: LibrarySection) =>
        libraryRow({ kind: 'genres', name: genre.name }, section, {
          cover: <GenreArtwork covers={genre.covers} />,
          coverBadge: TagsIcon,
          title: genre.name,
          subtitle: collectionSubtitle(genre),
          context: { kind: 'genre', name: genre.name },
        }),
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
    return recent
      .map((entry) => {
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
      })
      .filter((row): row is LibraryRow => row !== undefined)
  }, [query, recent, tracks, albums, artists, playlists, genres, lyricsIndex, navigate, locate, folders, done])
}
