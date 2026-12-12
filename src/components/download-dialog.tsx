import {
  type InfiniteData,
  type UseInfiniteQueryResult,
  type UseQueryResult,
  keepPreviousData,
  useInfiniteQuery,
  useIsMutating,
  useMutation,
  useQueries,
  useQuery,
} from '@tanstack/react-query'
import { open } from '@tauri-apps/plugin-dialog'
import {
  ArrowLeftIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  FolderIcon,
  FolderPlusIcon,
  SearchIcon,
  SkipBackIcon,
  SkipForwardIcon,
} from 'lucide-react'
import { Slot } from 'radix-ui'
import { type ReactNode, useEffect, useId, useMemo, useRef } from 'react'
import type {
  AudioQuality,
  DownloadPreview,
  DownloadRequest,
  FolderCheck,
  FoundPlaylist,
  FoundSong,
  PlaylistId,
  PlaylistPreview,
  SongSearchPage,
  SpotifyProfile,
} from '@/bindings'
import { ChipLabel } from '@/components/chip-label'
import { Count } from '@/components/count'
import { Cover, PlaylistArtwork, SourceCover, coverIcons } from '@/components/cover'
import { DownloadButton } from '@/components/download-progress-button'
import { isActive } from '@/components/downloads-button'
import { FoundSongColumns, FoundSongCover, FoundSongRow, PreviewIcon } from '@/components/found-song-row'
import { LibrarySearchField } from '@/components/library-search-field'
import { LibrarySongPreview, likelyLibraryRowClass } from '@/components/library-song-preview'
import { Marquee } from '@/components/marquee'
import { MediaGrid } from '@/components/media-card'
import { OverlayBadge } from '@/components/overlay-badge'
import { MetaStat, MetaStats, PageHeader } from '@/components/page-header'
import { PasteDownloadLinkButton, useClipboardDownloadLink } from '@/components/paste-download-link-button'
import {
  ServiceIcon,
  ServiceStack,
  isDownloadLink,
  isPlaylistLink,
  isSpotifyProfileLink,
  linkService,
  serviceNames,
} from '@/components/service-icon'
import { PinMarker } from '@/components/pin-controls'
import { SongResultSkeletons } from '@/components/song-result-skeletons'
import { VolumeControl } from '@/components/player-bar'
import { SeekBar } from '@/components/seek-bar'
import { Button } from '@/components/ui/button'
import { ClearButton } from '@/components/ui/clear-button'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { RadioCard, RadioGroup } from '@/components/ui/radio-group'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Shortcut } from '@/components/ui/shortcut'
import { ActiveTabPill, tabPillClass, tabPillListClass, tabPillTrackClass } from '@/components/ui/tab-pills'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useDebounced } from '@/lib/debounce'
import {
  DEFAULT_DOWNLOAD_SEARCH_TAB,
  type DownloadInput,
  type DownloadOpening,
  type DownloadOrigin as Origin,
  downloadHistory,
  useOpenDownloadDialog,
} from '@/lib/download-dialog-history'
import { formatBytes, plural } from '@/lib/format'
import { useLibrarySongMatches } from '@/lib/library-song-matches'
import { useOrderedPlaylists } from '@/lib/playlists'
import { pausePreview, playPreview, seekPreview, stopPreview, usePreview } from '@/lib/preview'
import { mutations, prioritizePlaylistPreview, queries } from '@/lib/query'
import { matcher, matchesFirst } from '@/lib/search'
import { DOWNLOAD_SEARCH_INPUT_ID, SEARCH_KEYS } from '@/lib/shortcuts'
import { cn } from '@/lib/utils'

/** Pause after the last key press before a typed link is looked up or a typed name searched for; a pasted link is looked up at once. */
const LOOKUP_DELAY_MS = 400

/** Most artists suggested in the empty dialog, the pinned ones first. */
const SUGGESTED_ARTISTS = 12

const searchTabs = [
  { value: DEFAULT_DOWNLOAD_SEARCH_TAB, label: 'Songs', icon: coverIcons.track },
  { value: 'playlists', label: 'Playlists', icon: coverIcons.playlist },
] as const

const playlistCardLayout = 'relative flex min-w-0 flex-col gap-2 rounded-md p-3'
const playlistCardSubtitle = '-mt-2 text-sm text-muted-foreground'

/** Labels of the qualities the preview offers. */
const qualityLabels = {
  original: 'Original',
  'mp3-320': 'MP3 320',
  'mp3-192': 'MP3 192',
  'mp3-128': 'MP3 128',
} as const satisfies Record<AudioQuality, string>

/** The folder a download from `origin` saves into, null for the one in the settings. */
const originFolder = (origin: Origin) => ('folder' in origin ? origin.folder : null)

/** The playlists a download from `origin` goes into. */
const originPlaylists = (origin: Origin) => ('playlistId' in origin ? [origin.playlistId] : [])

/** Triggers on library pages keep the download folder or playlist associated with their entry. */
export function DownloadDialog({
  origin,
  children,
  initialSearch,
}: { origin: Origin; children: ReactNode; initialSearch?: DownloadOpening }) {
  const openDownload = useOpenDownloadDialog()
  const id = useId()
  return (
    <Slot.Root id={id} aria-haspopup="dialog" onClick={() => openDownload(initialSearch, { id, origin })}>
      {children}
    </Slot.Root>
  )
}

export function DownloadDialogWindow() {
  const { id, view, close, update } = downloadHistory.useView()
  return (
    <Dialog key={id} open={view !== undefined} onOpenChange={(open) => !open && close()}>
      {view !== undefined && (
        <DownloadForm
          origin={view.origin}
          input={view.input}
          triggerId={view.triggerId}
          updateInput={(changes) => update((session) => ({ ...session, input: { ...session.input, ...changes } }))}
          updateDraft={(change) =>
            update((session) => ({ ...session, input: { ...session.input, draft: change(session.input.draft) } }))
          }
          onDone={close}
        />
      )}
    </Dialog>
  )
}

function DownloadForm({
  origin,
  input: { text, target, picked, pickedPlaylist, searchTab, profileQuery, draft },
  triggerId,
  updateInput,
  updateDraft,
  onDone,
}: {
  origin: Origin
  input: DownloadInput
  triggerId: string | undefined
  updateInput: (changes: Partial<DownloadInput>) => void
  updateDraft: (update: (draft: DownloadRequest | null) => DownloadRequest) => void
  onDone: () => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const settled = useDebounced(text.trim(), LOOKUP_DELAY_MS)
  // a typed link is looked up, and locked, once typing pauses
  useEffect(() => {
    if (target !== null || settled !== text.trim()) return
    const service = linkService(settled)
    if (service !== null && (service !== 'spotify' || isDownloadLink(settled))) updateInput({ target: settled })
  }, [settled, target, text, updateInput])
  // closing the dialog ends the preview, and the main player carries on
  useEffect(() => () => stopPreview('dialog'), [])
  /** Looks up a pasted link, also in place of the song shown, which it replaces. */
  const lookUp = (link: string) => {
    updateInput({ text: link, target: link, picked: null, pickedPlaylist: null, profileQuery: '', draft: null })
    inputRef.current?.focus()
  }
  const prepare = useQuery(queries.prepareDownloads())
  const shown = picked?.videoUrl ?? target
  const profileLink = target !== null && isSpotifyProfileLink(target) ? target : null
  const playlistLink = pickedPlaylist?.url ?? (target !== null && isPlaylistLink(target) ? target : null)
  const showingPlaylist = playlistLink !== null && picked === null
  const spotifyCollection = profileLink !== null || (playlistLink !== null && linkService(playlistLink) === 'spotify')
  const profile = useQuery({
    ...queries.downloadSpotifyProfile(profileLink ?? ''),
    enabled: profileLink !== null,
  })
  const profilePlaylistCounts = usePlaylistPreviewCounts(profile.data?.playlists ?? [], profileLink !== null)
  const playlist = useQuery({
    ...queries.downloadPlaylistPreview(playlistLink ?? ''),
    enabled: playlistLink !== null && prepare.isSuccess,
  })
  const preview = useQuery({
    ...queries.downloadPreview(shown ?? ''),
    enabled: shown !== null && !showingPlaylist && (profileLink === null || picked !== null) && prepare.isSuccess,
  })
  const inputService = linkService(text)
  const clipboardLink = useClipboardDownloadLink(inputService === null)
  const service = shown === null ? inputService : linkService(shown)
  const isSearchText = text.trim() !== '' && inputService === null
  /** The name last searched for, kept while a picked song is shown, so the dialog's player can step through its results. */
  const searched = isSearchText && linkService(settled) === null ? settled : ''
  const showSearchTabs =
    !spotifyCollection && (picked !== null || (shown === null && (isSearchText || pickedPlaylist !== null)))
  const setupFeedback = !prepare.isSuccess ? (
    <ToolsSetupFeedback
      preparing={prepare.isPending || prepare.isFetching}
      searching={isSearchText}
      failed={prepare.error?.message}
      retry={() => void prepare.refetch()}
    />
  ) : null
  const search = useInfiniteQuery({
    ...queries.downloadSongPages(searched),
    enabled: searched !== '',
    placeholderData: keepPreviousData,
  })
  const songs = useMemo(() => {
    const byUrl = new Map<string, FoundSong>()
    for (const page of search.data?.pages ?? []) {
      for (const song of page.songs) {
        if (!byUrl.has(song.videoUrl)) byUrl.set(song.videoUrl, song)
      }
    }
    return [...byUrl.values()]
  }, [search.data])
  const playlistSongs = useMemo(
    () =>
      (playlist.data?.songs ?? []).map(
        ({ url, title, artists, album, durationMs, coverUrl }): FoundSong => ({
          videoUrl: url,
          title,
          artists,
          album,
          durationMs,
          cover: coverUrl === null ? null : { thumb: coverUrl, full: coverUrl },
        }),
      ),
    [playlist.data],
  )
  const pickSong = (found: FoundSong) => updateInput({ picked: found, draft: null })
  const pickPlaylist = (playlist: FoundPlaylist) => {
    prioritizePlaylistPreview(playlist.url)
    updateInput({ pickedPlaylist: playlist })
  }
  const returnToResults = () => {
    updateInput({ picked: null, pickedPlaylist: picked === null ? null : pickedPlaylist, draft: null })
    inputRef.current?.focus()
  }
  const songDetail =
    !showingPlaylist &&
    shown !== null &&
    service !== null &&
    (preview.isFetching ? (
      <DialogBody className="px-4 pt-0">
        <SongResultSkeletons rows={1} label={`Looking up the song on ${serviceNames[service]}…`} />
      </DialogBody>
    ) : preview.error !== null ? (
      <DialogBody className="pt-0">
        <Status icon={<CircleAlertIcon className="text-destructive" />}>{preview.error.message}</Status>
      </DialogBody>
    ) : (
      preview.data !== undefined && (
        <PreviewForm
          key={preview.data.videoUrl}
          link={shown}
          preview={preview.data}
          found={picked}
          origin={origin}
          draft={draft}
          updateDraft={updateDraft}
          onDone={picked === null ? onDone : returnToResults}
        />
      )
    ))
  const searchDetail: SearchDetail | null =
    picked !== null
      ? { tab: pickedPlaylist === null ? searchTabs[0].value : searchTabs[1].value, content: songDetail }
      : showingPlaylist && pickedPlaylist !== null
        ? {
            tab: searchTabs[1].value,
            content: (
              <PlaylistDownload
                link={playlistLink}
                playlist={playlist}
                origin={origin}
                found={{ coverUrl: pickedPlaylist.coverUrl, songs: playlistSongs, onPick: pickSong }}
              />
            ),
          }
        : null

  return (
    <DialogContent
      className="h-[calc(100dvh-4rem)] max-w-3xl"
      onCloseAutoFocus={(event) => {
        const trigger = triggerId === undefined ? null : document.getElementById(triggerId)
        if (trigger !== null) {
          event.preventDefault()
          trigger.focus()
        }
      }}
    >
      <DialogHeader>
        <DialogTitle>Download more</DialogTitle>
        {/* the marks in the empty field say it to the eye, this to screen readers */}
        <DialogDescription className="sr-only">
          Search YouTube Music by song name or paste a link to a song, playlist or Spotify profile.
        </DialogDescription>
      </DialogHeader>
      <div className={cn('shrink-0 px-6 pt-6', showSearchTabs ? 'pb-4' : 'pb-6')}>
        <div className="group/field flex h-12 items-center gap-1 rounded-full bg-surface pr-2 has-[input:focus-visible]:bg-surface-hover">
          <label className="relative flex h-full min-w-0 flex-1 items-center">
            {service === null ? (
              // ringed with the field's own colour, which lightens while it has the focus
              <ServiceStack className="absolute left-3 *:ring-surface group-has-[input:focus-visible]/field:*:ring-surface-hover" />
            ) : (
              <ServiceIcon service={service} className="pointer-events-none absolute left-3" />
            )}
            <Input
              ref={inputRef}
              id={DOWNLOAD_SEARCH_INPUT_ID}
              autoFocus
              aria-label="Song name or link"
              aria-keyshortcuts={`Control+${SEARCH_KEYS[1]}`}
              placeholder="Song name or link"
              value={text}
              readOnly={shown !== null || pickedPlaylist !== null}
              onChange={(event) => updateInput({ text: event.target.value })}
              onPaste={(event) => {
                const pasted = event.clipboardData.getData('text').trim()
                if (!isDownloadLink(pasted)) return
                event.preventDefault()
                lookUp(pasted)
              }}
              className={cn(
                'h-full rounded-full border-0 bg-transparent focus-visible:bg-transparent read-only:text-muted-foreground',
                service === null ? 'pl-[4.5rem]' : 'pl-11',
              )}
            />
          </label>
          <Shortcut
            keys={SEARCH_KEYS}
            className="pointer-events-none shrink-0 group-has-[input:focus]/field:hidden"
          />
          {text !== '' && (
            <ClearButton
              className="static shrink-0"
              onClear={() =>
                updateInput({ text: '', target: null, picked: null, pickedPlaylist: null, profileQuery: '', draft: null })
              }
            />
          )}
          {inputService === null && <PasteDownloadLinkButton link={clipboardLink} onPaste={lookUp} />}
        </div>
      </div>
      {showSearchTabs ? (
        <SearchResults
          query={searched}
          setupFeedback={setupFeedback}
          search={search}
          songs={songs}
          origin={origin}
          tab={searchTab}
          onTabChange={(tab) =>
            updateInput({ searchTab: tab, pickedPlaylist: null, ...(picked === null ? {} : { picked: null, draft: null }) })
          }
          onBack={returnToResults}
          onPick={pickSong}
          onPickPlaylist={pickPlaylist}
          detail={searchDetail}
        />
      ) : spotifyCollection ? (
        <>
          {(picked !== null || pickedPlaylist !== null) && (
            <div className="shrink-0 px-6 pb-3">
              <Button type="button" variant="ghost" className="px-3" onClick={returnToResults}>
                <ArrowLeftIcon />
                {picked === null ? 'Back to profile' : 'Back to playlist'}
              </Button>
            </div>
          )}
          {profileLink !== null && playlistLink === null ? (
            <SpotifyProfileDownload
              profile={profile}
              playlistCounts={profilePlaylistCounts}
              query={profileQuery}
              onQueryChange={(query) => updateInput({ profileQuery: query })}
              onPickPlaylist={pickPlaylist}
            />
          ) : setupFeedback !== null ? (
            setupFeedback
          ) : showingPlaylist ? (
            <PlaylistDownload
              link={playlistLink}
              playlist={playlist}
              origin={origin}
              found={{ coverUrl: pickedPlaylist?.coverUrl ?? null, songs: playlistSongs, onPick: pickSong }}
            />
          ) : (
            songDetail
          )}
        </>
      ) : setupFeedback !== null ? (
        setupFeedback
      ) : (
        <>
          {text.trim() === '' && <ArtistSuggestions onPick={(name) => updateInput({ text: name })} />}
          {showingPlaylist && pickedPlaylist === null && (
            <PlaylistDownload link={playlistLink} playlist={playlist} origin={origin} found={null} />
          )}
          {songDetail}
        </>
      )}
      {/* outside both views, so the song keeps playing when it is picked and while its form is shown */}
      {prepare.isSuccess && (
        <PreviewBar songs={pickedPlaylist !== null || spotifyCollection ? playlistSongs : searched === '' ? [] : songs} />
      )}
    </DialogContent>
  )
}

function SpotifyProfileDownload({
  profile,
  playlistCounts,
  query,
  onQueryChange,
  onPickPlaylist,
}: {
  profile: UseQueryResult<SpotifyProfile>
  playlistCounts: ReturnType<typeof usePlaylistPreviewCounts>
  query: string
  onQueryChange: (query: string) => void
  onPickPlaylist: (playlist: FoundPlaylist) => void
}) {
  if (profile.isPending) {
    return (
      <DialogBody className="gap-0.5 px-4 pt-0">
        <SongResultSkeletons label="Loading profile…" />
      </DialogBody>
    )
  }
  if (profile.isError) {
    return <CollectionLookupError message={profile.error.message} retry={() => void profile.refetch()} />
  }
  const { name, imageUrl, playlistCount, playlists } = profile.data
  const matches = matcher(query)
  const cards = matchesFirst(playlists, (playlist) => matches(playlist.title))
  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="flex flex-col gap-3 pb-6">
        <PageHeader
          inDialog
          eyebrow="Spotify profile"
          title={name}
          remoteArt={imageUrl}
          cover={
            imageUrl === null ? (
              <Cover src={null} kind="artist" />
            ) : (
              <SourceCover source={{ kind: 'web', url: imageUrl }} className="rounded-full" />
            )
          }
          meta={<span>{plural(playlistCount, 'public playlist')}</span>}
        />
        {playlists.length < playlistCount && (
          <p className="px-6 text-sm text-muted-foreground">
            Showing {playlists.length} of {plural(playlistCount, 'public playlist')}.
          </p>
        )}
        <div className="flex justify-end px-6">
          <LibrarySearchField label="Search playlists" query={query} onQueryChange={onQueryChange} />
        </div>
        <MediaGrid>
          {cards.map(({ item: playlist, match }) => (
            <PlaylistSearchCard
              key={playlist.url}
              playlist={playlist}
              trackCount={playlist.trackCount ?? playlistCounts[playlist.url] ?? null}
              onPick={() => onPickPlaylist(playlist)}
              className={cn(!match && 'opacity-35')}
            />
          ))}
        </MediaGrid>
      </div>
    </ScrollArea>
  )
}

type FoundPlaylistTracks = { coverUrl: FoundPlaylist['coverUrl']; songs: FoundSong[]; onPick: (song: FoundSong) => void }

function CollectionLookupError({ message, retry }: { message: Error['message']; retry: () => void }) {
  return (
    <DialogBody className="pt-0">
      <Status icon={<CircleAlertIcon className="text-destructive" />}>{message}</Status>
      <Button type="button" variant="secondary" className="self-start" onClick={retry}>
        Retry
      </Button>
    </DialogBody>
  )
}

function PlaylistDownload({
  link,
  playlist,
  origin,
  found,
}: {
  link: string
  playlist: UseQueryResult<PlaylistPreview>
  origin: Origin
  found: FoundPlaylistTracks | null
}) {
  if (playlist.isPending) {
    return (
      <>
        <DialogBody className="gap-0.5 px-4 pt-0">
          <SongResultSkeletons matchLibraryRowSize={found !== null} label="Loading playlist…" />
        </DialogBody>
        <PlaylistDownloadFooter fromSearch={found !== null} />
      </>
    )
  }
  if (playlist.isError) {
    return <CollectionLookupError message={playlist.error.message} retry={() => void playlist.refetch()} />
  }
  return <PlaylistDownloadPreview link={link} preview={playlist.data} origin={origin} found={found} />
}

function PlaylistDownloadPreview({
  link,
  preview,
  origin,
  found,
}: {
  link: string
  preview: PlaylistPreview
  origin: Origin
  found: FoundPlaylistTracks | null
}) {
  const options = mutations.startPlaylistDownload(link)
  const start = useMutation(options)
  const starting = useIsMutating({ mutationKey: options.mutationKey }) > 0
  const urls = new Set(preview.songs.map((song) => song.url))
  const { data: active = false } = useQuery({
    ...queries.downloads(),
    select: (downloads) => downloads.some((download) => urls.has(download.videoUrl) && isActive(download.stage)),
  })
  const destination = 'playlistId' in origin ? origin.playlistId : null
  const count = preview.songs.length
  const coverUrl = preview.coverUrl ?? found?.coverUrl ?? null
  const durationMs = preview.songs.reduce<number | null>(
    (total, song) => (total === null || song.durationMs === null ? null : total + song.durationMs),
    0,
  )
  const limitNotice = preview.limit !== null && (
    <p className="text-sm text-muted-foreground">
      {preview.total === null
        ? `Spotify provides up to the first ${preview.limit} tracks for this link.`
        : `Showing ${preview.limit} of ${plural(preview.total, 'track')}.`}
    </p>
  )
  const startDownload = (savePlaylist: boolean | null) => {
    start.mutate({ preview, folder: originFolder(origin), destination: found === null ? destination : null, savePlaylist })
  }
  return (
    <>
      <ScrollArea className="min-h-0 flex-1">
        <div className={cn('flex flex-col gap-3 px-6 pb-6 *:shrink-0', found !== null && 'px-0')}>
          {found !== null ? (
            <PageHeader
              inDialog
              eyebrow="Playlist"
              title={preview.title}
              remoteArt={coverUrl}
              cover={
                coverUrl === null ? (
                  <Cover src={null} kind="playlist" />
                ) : (
                  <SourceCover source={{ kind: 'web', url: coverUrl }} />
                )
              }
              meta={
                <>
                  <MetaStats>
                    <MetaStat kind="songs" value={count} />
                    {count > 0 && durationMs !== null && <MetaStat kind="length" value={durationMs} />}
                  </MetaStats>
                  {preview.skipped > 0 && <span>{preview.skipped} unavailable or repeated</span>}
                </>
              }
            />
          ) : (
            <div>
              <h3 className="text-lg font-semibold">{preview.title}</h3>
              <p className="text-sm text-muted-foreground">
                {plural(count, 'song')}
                {preview.skipped > 0 ? ` · ${preview.skipped} unavailable or repeated` : ''}
              </p>
              {count > 0 && (
                <p className="text-sm text-muted-foreground">
                  {destination === null ? 'Creates a playlist in Aio.' : 'Adds the songs to this playlist.'}
                </p>
              )}
              {limitNotice}
            </div>
          )}
          {found === null ? (
            <ol className="flex flex-col gap-1" aria-label="Playlist songs">
              <LinkedPlaylistSongRows songs={preview.songs} />
            </ol>
          ) : (
            <div className="flex min-w-0 flex-col gap-0.5 px-4" role="group" aria-label="Playlist songs">
              {limitNotice && <div className="px-2">{limitNotice}</div>}
              <DownloadSongRows songs={found.songs} origin={origin} onPick={found.onPick} />
            </div>
          )}
        </div>
      </ScrollArea>
      <PlaylistDownloadFooter
        fromSearch={found !== null}
        download={{ count, busy: starting || active, start: startDownload }}
      />
    </>
  )
}

function PlaylistDownloadFooter({
  fromSearch,
  download,
}: {
  fromSearch: boolean
  download?: { count: number; busy: boolean; start: (savePlaylist: boolean | null) => void }
}) {
  const disabled = download === undefined || download.busy || download.count === 0
  const songCount = download === undefined ? 'songs' : plural(download.count, 'song')
  return (
    <DialogFooter>
      {fromSearch ? (
        <>
          <Button type="button" variant="secondary" disabled={disabled} onClick={() => download?.start(false)}>
            Download all
          </Button>
          <Button type="button" variant="light" disabled={disabled} onClick={() => download?.start(true)}>
            Save as playlist
          </Button>
        </>
      ) : (
        <Button type="button" variant="light" disabled={disabled} onClick={() => download?.start(null)}>
          {download?.busy ? 'Downloading…' : `Download ${songCount}`}
        </Button>
      )}
    </DialogFooter>
  )
}

/** Pills of the pinned artists, then of those with the most songs, that search for more of their songs while the field is empty. */
function ArtistSuggestions({ onPick }: { onPick: (name: string) => void }) {
  const { data: artists = [] } = useQuery(queries.artists())
  const pinned = artists.filter((artist) => artist.pin !== null).toSorted((a, b) => (a.pin ?? 0) - (b.pin ?? 0))
  const largest = artists.filter((artist) => artist.pin === null).toSorted((a, b) => b.trackCount - a.trackCount)
  const suggested = [...pinned, ...largest].slice(0, SUGGESTED_ARTISTS)
  if (suggested.length === 0) return null
  return (
    <DialogBody className="pt-0">
      <div className="flex flex-wrap gap-2">
        {suggested.map((artist) => (
          <button
            key={artist.id}
            type="button"
            onClick={() => onPick(artist.name)}
            className="flex h-9 cursor-pointer items-center gap-2 rounded-full bg-secondary py-1 pr-3.5 pl-1 text-sm font-medium transition-colors hover:bg-accent"
          >
            <Cover src={artist.cover} kind="artist" className="size-7" />
            <ChipLabel>{artist.name}</ChipLabel>
            {artist.pin !== null && <PinMarker />}
          </button>
        ))}
      </div>
    </DialogBody>
  )
}

type SearchDetail = { tab: (typeof searchTabs)[number]['value']; content: ReactNode }

/** Online playlists and songs for the typed name. */
function SearchResults({
  query,
  setupFeedback,
  search,
  songs,
  origin,
  tab,
  onTabChange,
  onBack,
  onPick,
  onPickPlaylist,
  detail,
}: {
  query: string
  setupFeedback: ReactNode
  search: UseInfiniteQueryResult<InfiniteData<SongSearchPage>>
  songs: FoundSong[]
  origin: Origin
  tab: string
  onTabChange: (value: string) => void
  onBack: () => void
  onPick: (found: FoundSong) => void
  onPickPlaylist: (playlist: FoundPlaylist) => void
  detail: SearchDetail | null
}) {
  const canSearchPlaylists = query !== '' && setupFeedback === null
  const playlistSearch = useQuery({
    ...queries.downloadPlaylistSearch(query),
    enabled: canSearchPlaylists,
    placeholderData: keepPreviousData,
  })
  const playlists = playlistSearch.data ?? []
  const playlistCounts = usePlaylistPreviewCounts(playlists, canSearchPlaylists && !playlistSearch.isPlaceholderData)

  return (
    <Tabs value={tab} onValueChange={onTabChange} className="min-h-0 flex-1">
      <div className="flex shrink-0 items-center gap-2 px-6">
        <TabsList aria-label="Search results" className={tabPillListClass}>
          {searchTabs.map(({ value, label, icon: Icon }) => (
            <TabsTrigger
              key={value}
              value={value}
              className={cn(tabPillClass, 'py-0 data-[state=active]:bg-transparent')}
              onClick={value === tab && detail?.tab === value ? onBack : undefined}
            >
              {tab === value && <ActiveTabPill layoutId="download-search-tab-chip" />}
              <Icon aria-hidden="true" />
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
        {detail !== null && (
          <Button type="button" variant="ghost" autoFocus className="px-3" onClick={onBack}>
            <ArrowLeftIcon />
            Back to {detail.tab}
          </Button>
        )}
      </div>
      <TabsContent value={searchTabs[0].value} className="min-h-0 data-[state=active]:flex data-[state=active]:flex-col">
        {setupFeedback !== null ? (
          setupFeedback
        ) : detail?.tab === searchTabs[0].value ? (
          detail.content
        ) : (
          <SongSearchResults query={query} search={search} songs={songs} origin={origin} onPick={onPick} />
        )}
      </TabsContent>
      <TabsContent value={searchTabs[1].value} className="min-h-0 data-[state=active]:flex data-[state=active]:flex-col">
        {setupFeedback !== null ? (
          setupFeedback
        ) : detail?.tab === searchTabs[1].value ? (
          detail.content
        ) : playlistSearch.isSuccess && !playlistSearch.isPlaceholderData && playlists.length === 0 ? (
          <EmptySearchResults query={query} />
        ) : (
          <ScrollArea
            className={cn('min-h-0 flex-1 transition-opacity', playlistSearch.isPlaceholderData && 'opacity-60')}
          >
            <div className="pb-6">
              {playlistSearch.isPending && (
                <p role="status" className="sr-only">
                  Searching for playlists…
                </p>
              )}
              <MediaGrid>
                {playlistSearch.isPending
                  ? [0, 1, 2, 3].map((card) => (
                      <div key={card} className={playlistCardLayout} aria-hidden="true">
                        <div className="skeleton-pulse aspect-square w-full rounded-md" />
                        <div className="flex h-[1lh] items-center">
                          <div className="skeleton-pulse h-[1em] w-3/4 rounded-sm" />
                        </div>
                        <div className={cn(playlistCardSubtitle, 'flex h-[1lh] items-center')}>
                          <div className="skeleton-pulse h-[1em] w-1/2 rounded-sm" />
                        </div>
                      </div>
                    ))
                  : playlists.map((playlist) => (
                      <PlaylistSearchCard
                        key={playlist.url}
                        playlist={playlist}
                        trackCount={playlist.trackCount ?? playlistCounts[playlist.url] ?? null}
                        onPick={() => onPickPlaylist(playlist)}
                      />
                    ))}
              </MediaGrid>
            </div>
          </ScrollArea>
        )}
      </TabsContent>
    </Tabs>
  )
}

/** Load the same preview that opens on click, and use its total on the playlist card. */
function usePlaylistPreviewCounts(playlists: readonly FoundPlaylist[], enabled = true) {
  return useQueries({
    queries: playlists.map(({ url }) => ({
      ...queries.downloadPlaylistPreview(url),
      enabled,
      select: ({ total, songs, skipped, limit }: PlaylistPreview) =>
        total ?? (limit === null ? songs.length + skipped : null),
    })),
    combine: (results) => Object.fromEntries(playlists.map(({ url }, index) => [url, results[index]?.data] as const)),
  })
}

function PlaylistSearchCard({
  playlist,
  trackCount,
  onPick,
  className,
}: {
  playlist: FoundPlaylist
  trackCount: number | null
  onPick: () => void
  className?: string
}) {
  const songCount = trackCount === null ? null : plural(trackCount, 'song')
  const description = [songCount, playlist.author].filter((part) => part !== null).join(' · ')
  return (
    <div
      className={cn(
        playlistCardLayout,
        'group transition-colors hover:bg-surface-hover focus-within:bg-surface-hover',
        className,
      )}
    >
      <div className="relative">
        {playlist.coverUrl === null ? (
          <Cover src={null} kind="playlist" className="w-full shadow-lg shadow-black/40" />
        ) : (
          <SourceCover source={{ kind: 'web', url: playlist.coverUrl }} className="w-full shadow-lg shadow-black/40" />
        )}
        {trackCount !== null && (
          <OverlayBadge placement="bottom-right" aria-hidden="true">
            <Count kind="songs" value={trackCount} />
          </OverlayBadge>
        )}
      </div>
      <Marquee className="font-semibold">{playlist.title}</Marquee>
      {playlist.author !== null && <Marquee className={playlistCardSubtitle}>{playlist.author}</Marquee>}
      <button
        type="button"
        aria-label={playlist.title}
        aria-description={description || undefined}
        onClick={onPick}
        className="absolute inset-0 cursor-pointer rounded-md outline-none focus-visible:ring-1 focus-visible:ring-ring/50"
      />
    </div>
  )
}

function EmptySearchResults({ query }: { query: string }) {
  return (
    <DialogBody className="pt-0">
      <Status icon={<SearchIcon />}>Nothing found for “{query}”</Status>
    </DialogBody>
  )
}

function SongSearchResults({
  query,
  search,
  songs,
  origin,
  onPick,
}: {
  query: string
  search: UseInfiniteQueryResult<InfiniteData<SongSearchPage>>
  songs: FoundSong[]
  origin: Origin
  onPick: (found: FoundSong) => void
}) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const endRef = useRef<HTMLDivElement>(null)
  const { fetchNextPage, hasNextPage, isFetching, isFetchNextPageError, isPlaceholderData } = search
  const canLoadMore = hasNextPage && !isFetching && !isFetchNextPageError && !isPlaceholderData
  useEffect(() => {
    viewportRef.current?.scrollTo({ top: 0 })
  }, [query])
  useEffect(() => {
    const viewport = viewportRef.current
    const end = endRef.current
    if (!canLoadMore || viewport === null || end === null) return

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) void fetchNextPage({ cancelRefetch: false })
      },
      { root: viewport, rootMargin: '0px 0px 160px' },
    )
    observer.observe(end)
    return () => observer.disconnect()
  }, [canLoadMore, fetchNextPage, search.data])
  if (search.isSuccess && !isPlaceholderData && songs.length === 0 && !hasNextPage)
    return <EmptySearchResults query={query} />
  return (
    <ScrollArea
      viewportRef={viewportRef}
      className={cn('min-h-0 flex-1 transition-opacity', isPlaceholderData && 'opacity-60')}
    >
      <div className="flex min-w-0 flex-col gap-0.5 px-4 pb-6">
        {search.isPending && <SongResultSkeletons matchLibraryRowSize />}
        <DownloadSongRows songs={songs} origin={origin} onPick={onPick} />
        {search.isFetchingNextPage && <SongResultSkeletons matchLibraryRowSize label="Loading more results…" />}
        {isFetchNextPageError && !search.isFetchingNextPage && (
          <div className="flex items-center justify-end px-2 py-3">
            <Button type="button" variant="secondary" onClick={() => void fetchNextPage({ cancelRefetch: false })}>
              Retry
            </Button>
          </div>
        )}
        {hasNextPage && <div ref={endRef} className="h-px" aria-hidden="true" />}
      </div>
    </ScrollArea>
  )
}

function DownloadSongRows({
  songs,
  origin,
  onPick,
}: {
  songs: FoundSong[]
  origin: Origin
  onPick: (song: FoundSong) => void
}) {
  const folder = originFolder(origin)
  const playlistIds = originPlaylists(origin)
  const libraryMatchesFor = useLibrarySongMatches()
  const matches = useMemo(
    () => songs.map((song) => ({ song, libraryMatches: libraryMatchesFor(song) })),
    [libraryMatchesFor, songs],
  )
  return matches.map(({ song, libraryMatches }) => (
    <FoundSongRow
      key={song.videoUrl}
      song={song}
      matchLibraryRowSize
      folder={folder}
      playlistIds={playlistIds}
      onPick={() => onPick(song)}
      libraryMatches={libraryMatches}
    />
  ))
}

function LinkedPlaylistSongRows({ songs }: { songs: PlaylistPreview['songs'] }) {
  const libraryMatchesFor = useLibrarySongMatches()
  return useMemo(
    () => songs.map((song) => {
      const matches = libraryMatchesFor({ ...song, videoUrl: song.url })
      const row = (
        <li
          key={song.url}
          className={cn(
            'flex min-w-0 items-center gap-3 rounded-md px-2 py-1.5',
            matches.length > 0 ? likelyLibraryRowClass : 'odd:bg-secondary/50',
          )}
        >
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-sm">{song.title}</span>
            <span className="truncate text-xs text-muted-foreground">{song.artists.join(', ')}</span>
          </div>
          <FoundSongColumns song={song} />
        </li>
      )
      return matches.length === 0 ? row : (
        <LibrarySongPreview key={song.url} tracks={matches}>
          {row}
        </LibrarySongPreview>
      )
    }),
    [libraryMatchesFor, songs],
  )
}

/** The dialog's player steps through the loaded results in their displayed order. */
function PreviewBar({ songs }: { songs: FoundSong[] }) {
  const song = usePreview(({ selection }) => (selection?.source === 'dialog' ? selection.song : null))
  const status = usePreview((state) => state.status)
  if (song === null) return null
  // a song from an earlier search is no longer in the list, so the next one is the first
  const index = songs.findIndex((found) => found.videoUrl === song.videoUrl)
  const before = index > 0 ? songs[index - 1] : undefined
  const after = songs[index + 1]
  return (
    // the main player bar's layout: the song, then the controls over the seek bar, then the volume
    <DialogFooter className="mt-auto grid grid-cols-[minmax(0,30%)_minmax(0,40%)_minmax(0,30%)] items-center gap-0 px-4 py-3">
      <div className="flex min-w-0 items-center gap-3 pr-3">
        <FoundSongCover song={song} className="size-12" />
        <div className="flex min-w-0 flex-col">
          <Marquee play="always" className="text-sm font-medium">
            {song.title}
          </Marquee>
          {song.artists.length > 0 && (
            <Marquee play="always" className="text-xs text-muted-foreground">
              {song.artists.join(', ')}
            </Marquee>
          )}
        </div>
      </div>
      <div className="flex min-w-0 flex-col items-center gap-1">
        <div className="flex items-center gap-4">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Previous"
            disabled={before === undefined}
            onClick={() => before !== undefined && void playPreview(before)}
          >
            <SkipBackIcon className="fill-current" />
          </Button>
          <Button
            type="button"
            variant="light"
            size="icon"
            aria-label={status === 'playing' ? 'Pause' : 'Play'}
            onClick={() => (status === 'playing' ? pausePreview() : void playPreview(song))}
          >
            <PreviewIcon status={status} />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Next"
            disabled={after === undefined}
            onClick={() => after !== undefined && void playPreview(after)}
          >
            <SkipForwardIcon className="fill-current" />
          </Button>
        </div>
        <PreviewSeek key={song.videoUrl} />
      </div>
      <div className="flex justify-end">
        <VolumeControl />
      </div>
    </DialogFooter>
  )
}

/** Where the preview has got, which a drag moves once it is let go. */
function PreviewSeek() {
  const positionMs = usePreview((state) => state.positionMs)
  const durationMs = usePreview((state) => state.durationMs)
  return (
    <SeekBar
      aria-label="Preview position"
      className="min-w-0"
      disabled={durationMs === 0}
      durationMs={durationMs}
      positionMs={positionMs}
      onSeek={seekPreview}
    />
  )
}

/** Keeps the dialog ready for input while setup prepares the download tools. */
function ToolsSetupFeedback({
  preparing,
  searching,
  failed,
  retry,
}: {
  preparing: boolean
  searching: boolean
  failed: string | undefined
  retry: () => void
}) {
  if (preparing)
    return searching ? (
      <DialogBody className="gap-0.5 px-4 pt-0">
        <SongResultSkeletons matchLibraryRowSize />
      </DialogBody>
    ) : null
  if (failed !== undefined)
    return (
      <DialogBody className="pt-0">
        <Status icon={<CircleAlertIcon className="text-destructive" />}>Setting up downloads failed: {failed}</Status>
        <Button type="button" variant="secondary" className="mt-3" onClick={retry}>
          Retry
        </Button>
      </DialogBody>
    )
  return null
}

function Status({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <p className="flex items-center gap-2 text-sm text-muted-foreground [&_svg]:size-4 [&_svg]:shrink-0">
      {icon}
      <span>{children}</span>
    </p>
  )
}

/** The song about to be downloaded, its tags taken from the search result it was picked from, when it was, over those guessed from the video. */
function PreviewForm({
  link,
  preview,
  found,
  origin,
  draft,
  updateDraft,
  onDone,
}: {
  link: string
  preview: DownloadPreview
  found: FoundSong | null
  origin: Origin
  draft: DownloadRequest | null
  updateDraft: (update: (draft: DownloadRequest | null) => DownloadRequest) => void
  onDone: () => void
}) {
  const coverUrl = found?.cover?.full ?? preview.coverUrl
  const durationMs = found?.durationMs ?? preview.durationMs
  const sourceUrl = preview.service === 'spotify' ? link : found?.videoUrl ?? preview.videoUrl
  const savedDraft = draft !== null && (draft.videoUrl === sourceUrl || draft.videoUrl === preview.videoUrl)
    ? { ...draft, videoUrl: sourceUrl }
    : null
  const form: DownloadRequest = savedDraft ?? {
    videoUrl: sourceUrl,
    title: found?.title ?? preview.title,
    artists: found !== null && found.artists.length > 0 ? found.artists : preview.artists,
    album: found?.album ?? preview.album,
    durationMs,
    year: preview.year,
    cover: coverUrl === null ? null : { kind: 'web', url: coverUrl },
    quality: 'original',
    folder: originFolder(origin),
    playlistIds: originPlaylists(origin),
  }
  const { title, artists, quality, folder, playlistIds } = form
  const edit = (changes: Partial<DownloadRequest>) =>
    updateDraft((current) => ({ ...(current?.videoUrl === form.videoUrl ? current : form), ...changes }))
  const options = mutations.startDownload(form.videoUrl)
  const start = useMutation(options)
  const starting = useIsMutating({ mutationKey: options.mutationKey }) > 0
  const { data: downloading = false } = useQuery({
    ...queries.downloads(),
    select: (downloads) =>
      downloads.some((d) => (d.videoUrl === sourceUrl || d.videoUrl === preview.videoUrl) && isActive(d.stage)),
  })
  const { data: check } = useQuery(queries.downloadFolder(folder))
  const blocked = title.trim() === '' || check === undefined || check.kind === 'overlaps'
  const downloadDisabled = blocked || starting || downloading
  const song: FoundSong = {
    videoUrl: sourceUrl,
    title,
    artists,
    album: form.album,
    durationMs,
    cover: coverUrl === null ? null : { thumb: found?.cover?.thumb ?? coverUrl, full: coverUrl },
  }
  const libraryMatchesFor = useLibrarySongMatches()

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault()
        if (downloadDisabled) return
        const videoUrl = preview.service === 'spotify' && quality !== 'original' ? preview.videoUrl : sourceUrl
        start.mutate({ ...form, videoUrl }, { onSuccess: onDone })
      }}
    >
      <div className="shrink-0 px-4 pb-4">
        <FoundSongRow
          song={song}
          libraryMatches={libraryMatchesFor(song)}
          showLibraryPreview={false}
          downloadAction={<DownloadButton type="submit" aria-label="Download" disabled={downloadDisabled} />}
        />
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div className="flex flex-col gap-5 px-6 pb-6 *:shrink-0">
          <Section title="Quality">
            <RadioGroup
              aria-label="Quality"
              orientation="horizontal"
              value={quality}
              onValueChange={(value) =>
                edit({ quality: preview.qualities.find((q) => q.quality === value)?.quality ?? quality })
              }
              className={cn('grid-cols-4 rounded-md', tabPillTrackClass)}
            >
              {preview.qualities.map((option) => (
                <RadioCard
                  key={option.quality}
                  value={option.quality}
                  className="relative isolate flex-col items-start gap-0.5 border-transparent text-muted-foreground data-[state=checked]:border-transparent data-[state=checked]:bg-transparent data-[state=checked]:text-foreground"
                >
                  {option.quality === quality && <ActiveTabPill layoutId="download-quality-tab" className="rounded-md" />}
                  <span className="font-semibold">{qualityLabels[option.quality]}</span>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {option.quality === 'original' ? `AAC ${option.kbps}` : option.kbps} kbps
                  </span>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    ~{formatBytes(option.estimatedBytes)}
                  </span>
                </RadioCard>
              ))}
            </RadioGroup>
          </Section>
          <PlaylistPicker selected={playlistIds} onChange={(playlistIds) => edit({ playlistIds })} />
          <Section title="Save to">
            <div className="flex items-center gap-3 rounded-md bg-secondary px-3 py-2 text-sm">
              <FolderIcon className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate select-text">{check?.path ?? '…'}</span>
              {folder !== null && !('folder' in origin) && (
                <Button type="button" variant="ghost" size="sm" onClick={() => edit({ folder: null })}>
                  Default
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={async () => {
                  const picked = await open({
                    directory: true,
                    title: 'Save the song to',
                    ...(check && { defaultPath: check.path }),
                  })
                  if (picked !== null) edit({ folder: picked })
                }}
              >
                Change
              </Button>
            </div>
            {check !== undefined && <FolderNote check={check} />}
          </Section>
        </div>
      </ScrollArea>
    </form>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid gap-2">
      <h3 className="text-sm font-semibold text-muted-foreground">{title}</h3>
      {children}
    </section>
  )
}

function FolderNote({ check }: { check: FolderCheck }) {
  switch (check.kind) {
    case 'inLibrary':
      return <Status icon={<CircleCheckIcon className="text-primary" />}>In your library</Status>
    case 'willBeAdded':
      return <Status icon={<FolderPlusIcon />}>This folder will be added to your library</Status>
    case 'overlaps':
      return (
        <Status icon={<CircleAlertIcon className="text-destructive" />}>
          This folder contains {check.existing}, which is already in your library; pick that folder or one inside it
        </Status>
      )
    default:
      return check satisfies never
  }
}

/** Tiles of every playlist, a big cover over its name, that pick the ones the song should be added to once it is downloaded; a picked tile is outlined in the accent colour. */
function PlaylistPicker({ selected, onChange }: { selected: PlaylistId[]; onChange: (ids: PlaylistId[]) => void }) {
  const playlists = useOrderedPlaylists()
  if (playlists.length === 0) return null
  return (
    <Section title="Add to playlists">
      <div className="grid grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-1">
        {playlists.map((playlist) => {
          const picked = selected.includes(playlist.id)
          return (
            <button
              key={playlist.id}
              type="button"
              aria-pressed={picked}
              onClick={() =>
                onChange(picked ? selected.filter((id) => id !== playlist.id) : [...selected, playlist.id])
              }
              className="group flex min-w-0 cursor-pointer flex-col gap-2 rounded-lg p-2 text-left text-sm outline-1 -outline-offset-1 outline-transparent transition-[outline-color] hover:bg-surface-hover focus-visible:bg-surface-hover aria-pressed:outline-primary"
            >
              <PlaylistArtwork playlist={playlist} className="w-full" />
              <span className="truncate font-medium group-aria-pressed:text-primary">{playlist.name}</span>
            </button>
          )
        })}
      </div>
    </Section>
  )
}
