import {
  type InfiniteData,
  type UseInfiniteQueryResult,
  type UseQueryResult,
  keepPreviousData,
  useMutation,
  useQueries,
  useQuery,
} from '@tanstack/react-query'
import {
  XIcon,
  ArrowLeftIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  DownloadIcon,
  FolderPlusIcon,
  SkipBackIcon,
  SkipForwardIcon,
} from 'lucide-react'
import { type ComponentProps, type ReactNode, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type {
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
import { DownloadFolderPicker } from '@/components/download-folder-picker'
import { DownloadButton } from '@/components/download-progress-button'
import { FoundSongColumns, FoundSongCover, FoundSongRow, PreviewIcon } from '@/components/found-song-row'
import { LibrarySearchField } from '@/components/library-search-field'
import { LibrarySongPreview, likelyLibraryRowClass } from '@/components/library-song-preview'
import { Marquee } from '@/components/marquee'
import { MediaGrid } from '@/components/media-card'
import { OverlayBadge } from '@/components/overlay-badge'
import { PageHeader, TrackMetaStats } from '@/components/page-header'
import { PasteDownloadLinkButton, pasteDownloadLink, useClipboardDownloadLink } from '@/components/paste-download-link-button'
import { PlayerTrackText } from '@/components/player-track-text'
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
  DialogForm,
  DialogHeader,
} from '@/components/ui/dialog'
import { TumbleweedMessage } from '@/components/tumbleweed-message'
import { InlineNote } from '@/components/ui/inline-note'
import { Input } from '@/components/ui/input'
import { Halftone, usePanelHalftone } from '@/components/halftone'
import {
  BitrateFilter,
  SourceSidebar,
  SongResultsTable,
  bitrateText,
  downloadFooterClass,
  useBitrateFilter,
  useSongSources,
} from '@/components/download-sources'
import { ScreenReaderStatus } from '@/components/ui/screen-reader-status'
import { TextSkeletonLine } from '@/components/ui/text-skeleton'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Shortcut } from '@/components/ui/shortcut'
import { PillTabsTrigger, tabPillListClass } from '@/components/ui/tab-pills'
import { Tabs, TabsContent, TabsList } from '@/components/ui/tabs'
import { useDebounced } from '@/lib/debounce'
import {
  DEFAULT_DOWNLOAD_SEARCH_TAB,
  type DownloadInput,
  type DownloadOpening,
  type DownloadOrigin as Origin,
  downloadHistory,
  emptyDownloadSelection,
  originFolder,
  originPlaylists,
  useOpenDownloadDialog,
} from '@/lib/download-dialog-history'
import { type SearchSource, foundDownloadRequest, isActiveDownload, useDownloadStart } from '@/lib/downloads'
import { reportError } from '@/lib/errors'
import { formatBytes, formatClock, plural, trackListDuration, webCoverSource } from '@/lib/format'
import { useLibrarySongMatches } from '@/lib/library-song-matches'
import { splitPinned } from '@/lib/pins'
import { useOrderedPlaylists } from '@/lib/playlists'
import { pausePreview, playPreview, seekPreview, usePreview, useStopPreviewOnClose } from '@/lib/preview'
import { mutations, prioritizePlaylistPreview, queries } from '@/lib/query'
import { matcher, matchesFirst } from '@/lib/search'
import { DOWNLOAD_SEARCH_INPUT_ID, SEARCH_ARIA_SHORTCUT, SEARCH_KEYS } from '@/lib/shortcuts'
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

/** Triggers on library pages keep the download folder or playlist associated with their entry. */
export function DownloadMoreButton({ origin, initialSearch }: { origin: Origin; initialSearch?: DownloadOpening }) {
  const openDownload = useOpenDownloadDialog()
  const id = useId()
  return (
    <Button
      variant="secondary"
      id={id}
      aria-haspopup="dialog"
      onClick={() => openDownload(initialSearch, { id, origin })}
    >
      <DownloadIcon />
      Download more
    </Button>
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
  useStopPreviewOnClose('dialog')
  /** Looks up a pasted link, also in place of the song shown, which it replaces. */
  const lookUp = (link: string) => {
    updateInput({ ...emptyDownloadSelection, text: link, target: link })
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
  const { data: disabledSources } = useQuery(queries.disabledSources())
  /** The name last searched for, kept while a picked song is shown, so the dialog's player can step through its results. */
  const searched = disabledSources !== undefined && isSearchText && settled === text.trim() ? settled : ''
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
  const sources = useSongSources(searched, disabledSources ?? [])
  const [preferred, setPreferred] = useState<SearchSource>('youtubeMusic')
  const availableSource = (current: SearchSource, disabled: NonNullable<typeof disabledSources>) =>
    disabled.includes(current)
      ? Object.values(sources).find(({ service }) => !disabled.includes(service))?.service ?? 'youtubeMusic'
      : current
  const active = availableSource(preferred, disabledSources ?? [])
  const [sourceDraft, setSourceDraft] = useState<SearchSource[] | null>(null)
  const saveSources = useMutation(mutations.setDisabledSources())
  const [selected, setSelected] = useState<FoundSong | null>(null)
  const { search, songs: results } = sources[active]
  const { matches: songs, hq, setHq, checkBatch } = useBitrateFilter(results)
  const panelHalftone = usePanelHalftone(showSearchTabs && songs.some((song) => song.cover?.full != null))
  const positions = useMemo(() => new Map<SearchSource, number>(), [searched, hq])
  const filter = <BitrateFilter checked={hq} onChange={setHq} />
  const showSources = inputService === null && target === null
  const youtube = active === 'youtubeMusic'
  const closePanel = () => setSelected(null)
  useLayoutEffect(() => {
    setSelected(null)
  }, [text])
  const selectSource = (next: SearchSource) => {
    setPreferred(next)
    if (active === next) return
    closePanel()
    updateInput({ ...emptyDownloadSelection, searchTab: DEFAULT_DOWNLOAD_SEARCH_TAB })
  }
  const scroll = { positions, source: active, selectedUrl: selected?.videoUrl, checkBatch }
  const queued = (song: FoundSong) => setSelected((current) => (current === song ? null : current))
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
        <InlineNote icon={<CircleAlertIcon className="text-destructive" />}>{preview.error.message}</InlineNote>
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
  const playlistDetail = showingPlaylist ? (
    <PlaylistDownload
      link={playlistLink}
      playlist={playlist}
      origin={origin}
      found={
        pickedPlaylist !== null || spotifyCollection
          ? { coverUrl: pickedPlaylist?.coverUrl ?? null, songs: playlistSongs, onPick: pickSong }
          : null
      }
    />
  ) : null
  const searchDetail: SearchDetail | null =
    picked !== null
      ? { tab: pickedPlaylist === null ? searchTabs[0].value : searchTabs[1].value, content: songDetail }
      : showingPlaylist && pickedPlaylist !== null
        ? { tab: searchTabs[1].value, content: playlistDetail }
        : null

  return (
    <DialogContent
      expandable
      className="h-[calc(100dvh-4rem)] w-[calc(100%-2rem)] max-w-[1200px] bg-background px-2 pb-2"
      onEscapeKeyDown={(event) => {
        if (selected !== null) {
          event.preventDefault()
          closePanel()
        } else if (showSources && sourceDraft !== null) {
          event.preventDefault()
          if (!saveSources.isPending) setSourceDraft(null)
        }
      }}
      onCloseAutoFocus={(event) => {
        const trigger = triggerId === undefined ? null : document.getElementById(triggerId)
        if (trigger !== null) {
          event.preventDefault()
          trigger.focus()
        }
      }}
    >
      <DialogHeader heading="Download more" className="border-b-0">
        {/* the marks in the empty field say it to the eye, this to screen readers */}
        <DialogDescription className="sr-only">
          Search music sources by song name or paste a link to a song, playlist or Spotify profile.
        </DialogDescription>
      </DialogHeader>
      <div className="flex min-h-0 flex-1 gap-2">
        {showSources && disabledSources !== undefined && (
          <SourceSidebar
            active={active}
            query={text.trim()}
            sources={sources}
            searching={searched !== ''}
            onSelect={selectSource}
            draft={sourceDraft}
            saving={saveSources.isPending}
            onSave={(draft) => {
              saveSources.mutate(draft, {
                onSuccess: (disabled) => {
                  selectSource(availableSource(active, disabled))
                  setSourceDraft(null)
                },
              })
            }}
            onDraftChange={setSourceDraft}
          />
        )}
        <div className="@container/content relative flex min-w-0 flex-1">
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-lg bg-surface">
            <div className={cn('shrink-0 px-6 pt-6', showSearchTabs ? 'pb-4' : 'pb-6')}>
              <div className="group/field flex h-12 items-center gap-1 rounded-full bg-card pr-2 has-[input:focus-visible]:bg-surface-hover">
                <label className="relative flex h-full min-w-0 flex-1 items-center">
                  {service === null ? (
                    // ringed with the field's own colour, which lightens while it has the focus
                    <ServiceStack className="absolute left-3 *:ring-card group-has-[input:focus-visible]/field:*:ring-surface-hover" />
                  ) : (
                    <ServiceIcon service={service} className="pointer-events-none absolute left-3" />
                  )}
                  <Input
                    ref={inputRef}
                    id={DOWNLOAD_SEARCH_INPUT_ID}
                    autoFocus
                    aria-label="Song name or link"
                    aria-keyshortcuts={SEARCH_ARIA_SHORTCUT}
                    placeholder="Song name or link"
                    value={text}
                    readOnly={shown !== null || pickedPlaylist !== null}
                    onChange={(event) => updateInput({ text: event.target.value })}
                    onPaste={(event) => pasteDownloadLink(event, lookUp)}
                    className={cn(
                      'h-full rounded-full border-0 bg-transparent text-base read-only:text-muted-foreground focus-visible:bg-transparent',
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
                    onClear={() => updateInput({ ...emptyDownloadSelection, text: '', target: null })}
                  />
                )}
                {inputService === null && <PasteDownloadLinkButton link={clipboardLink} onPaste={lookUp} />}
              </div>
            </div>
            {showSearchTabs && !youtube && searchDetail !== null ? (
              <>
                <div className="shrink-0 px-6 pb-3">
                  <DownloadBackButton destination={searchDetail.tab} autoFocus onClick={returnToResults} />
                </div>
                {setupFeedback ?? searchDetail.content}
              </>
            ) : showSearchTabs && !youtube ? (
              <>
                <div className="mb-4 flex shrink-0 px-6">{filter}</div>
                <SongSearchResults
                  query={searched}
                  search={search}
                  songs={songs}
                  origin={origin}
                  onPick={setSelected}
                  onQueued={queued}
                  scroll={scroll}
                />
              </>
            ) : showSearchTabs ? (
              <SearchResults
                filter={filter}
                scroll={scroll}
                query={searched}
                setupFeedback={setupFeedback}
                search={search}
                songs={songs}
                origin={origin}
                tab={searchTab}
                onTabChange={(tab) => {
                  closePanel()
                  updateInput({
                    searchTab: tab,
                    pickedPlaylist: null,
                    ...(picked === null ? {} : { picked: null, draft: null }),
                  })
                }}
                onBack={returnToResults}
                onPick={setSelected}
                onQueued={queued}
                onPickPlaylist={pickPlaylist}
                detail={searchDetail}
              />
            ) : spotifyCollection ? (
              <>
                {(picked !== null || pickedPlaylist !== null) && (
                  <div className="shrink-0 px-6 pb-3">
                    <DownloadBackButton
                      destination={picked === null ? 'profile' : 'playlist'}
                      onClick={returnToResults}
                    />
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
                ) : (
                  (playlistDetail ?? songDetail)
                )}
              </>
            ) : setupFeedback !== null && (youtube || !showSources) ? (
              setupFeedback
            ) : (
              <>
                {text.trim() === '' && <ArtistSuggestions onPick={(name) => updateInput({ text: name })} />}
                {pickedPlaylist === null && playlistDetail}
                {songDetail}
              </>
            )}
          </div>
          {selected !== null && (
            <div aria-hidden className="fixed inset-0 z-25 bg-black/25" onClick={closePanel} />
          )}
          {selected !== null && (
            <SongPanel
              key={selected.videoUrl}
              halftone={panelHalftone}
              song={selected}
              origin={origin}
              source={active}
              onClose={closePanel}
              onQueued={() => queued(selected)}
            />
          )}
        </div>
      </div>
      <PreviewBar songs={pickedPlaylist !== null || spotifyCollection ? playlistSongs : searched === '' ? [] : songs} />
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
  if (profile.isPending) return <DownloadLookupSkeleton label="Loading profile…" />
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
          cover={<SourceCover source={webCoverSource(imageUrl)} fallbackKind="artist" className="rounded-full" />}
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
              previewCount={playlistCounts[playlist.url]}
              onPick={onPickPlaylist}
              className={cn(!match && 'opacity-35')}
            />
          ))}
        </MediaGrid>
      </div>
    </ScrollArea>
  )
}

type FoundPlaylistTracks = { coverUrl: FoundPlaylist['coverUrl']; songs: FoundSong[]; onPick: (song: FoundSong) => void }

function DownloadLookupSkeleton(props: Pick<ComponentProps<typeof SongResultSkeletons>, 'label' | 'matchLibraryRowSize'>) {
  return (
    <DialogBody className="gap-0.5 px-4 pt-0">
      <SongResultSkeletons {...props} />
    </DialogBody>
  )
}

function DownloadBackButton({
  destination,
  ...props
}: Pick<ComponentProps<typeof Button>, 'autoFocus' | 'onClick'> & { destination: string }) {
  return (
    <Button type="button" variant="ghost" className="px-3" {...props}>
      <ArrowLeftIcon />
      Back to {destination}
    </Button>
  )
}

function CollectionLookupError({ message, retry }: { message?: Error['message']; retry: () => void }) {
  return (
    <DialogBody className="pt-0">
      {message !== undefined && <InlineNote icon={<CircleAlertIcon className="text-destructive" />}>{message}</InlineNote>}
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
        <DownloadLookupSkeleton matchLibraryRowSize={found !== null} label="Loading playlist…" />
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
  const { start, starting } = useDownloadStart(mutations.startPlaylistDownload(link))
  const urls = new Set(preview.songs.map((song) => song.url))
  const { data: active = false } = useQuery({
    ...queries.downloads(),
    select: (downloads) => downloads.some((download) => urls.has(download.videoUrl) && isActiveDownload(download.stage)),
  })
  const destination = 'playlistId' in origin ? origin.playlistId : null
  const count = preview.songs.length
  const coverUrl = preview.coverUrl ?? found?.coverUrl ?? null
  const durationMs = trackListDuration(preview.songs)
  const limitNotice = preview.limit !== null && (
    <p className="text-sm text-muted-foreground">
      {preview.total === null
        ? `Spotify provides up to the first ${preview.limit} tracks for this link.`
        : `Showing ${preview.limit} of ${plural(preview.total, 'track')}.`}
    </p>
  )
  const startDownload = (savePlaylist: boolean | null) => {
    start({ preview, folder: originFolder(origin), destination: found === null ? destination : null, savePlaylist })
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
              cover={<SourceCover source={webCoverSource(coverUrl)} fallbackKind="playlist" />}
              meta={
                <>
                  <TrackMetaStats trackCount={count} durationMs={durationMs} />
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
    <DialogFooter className={cn(downloadFooterClass, 'bg-transparent shadow-none')}>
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
  const { pinned, rest } = splitPinned(artists)
  const largest = rest.sort((a, b) => b.trackCount - a.trackCount)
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

type SearchScroll = {
  checkBatch: ReturnType<typeof useBitrateFilter>['checkBatch']
  positions: Map<SearchSource, number>
  source: SearchSource
  selectedUrl: FoundSong['videoUrl'] | undefined
}

/** Online playlists and songs for the typed name. */
function SearchResults({
  filter,
  scroll,
  onQueued,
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
  filter: ReactNode
  setupFeedback: ReactNode
  scroll: SearchScroll
  onQueued: (song: FoundSong) => void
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
      <div className="flex shrink-0 flex-wrap items-center gap-2 px-6">
        <TabsList aria-label="Search results" className={tabPillListClass}>
          {searchTabs.map(({ value, label, icon: Icon }) => (
            <PillTabsTrigger
              key={value}
              value={value}
              activeLayoutId={tab === value ? 'download-search-tab-chip' : undefined}
              onClick={value === tab && detail?.tab === value ? onBack : undefined}
            >
              <Icon aria-hidden="true" />
              {label}
            </PillTabsTrigger>
          ))}
        </TabsList>
        {tab === searchTabs[0].value && detail === null && filter}
        {detail !== null && <DownloadBackButton destination={detail.tab} autoFocus onClick={onBack} />}
      </div>
      {searchTabs.map(({ value }) => (
        <TabsContent key={value} value={value} className="min-h-0 data-[state=active]:flex data-[state=active]:flex-col">
          {setupFeedback !== null ? (
            setupFeedback
          ) : detail?.tab === value ? (
            detail.content
          ) : value === searchTabs[0].value ? (
            <SongSearchResults onQueued={onQueued} scroll={scroll} query={query} search={search} songs={songs} origin={origin} onPick={onPick} />
          ) : playlistSearch.isSuccess && !playlistSearch.isPlaceholderData && playlists.length === 0 ? (
            <EmptySearchResults />
          ) : (
            <ScrollArea
              className={cn('min-h-0 flex-1 transition-opacity', playlistSearch.isPlaceholderData && 'opacity-60')}
            >
              <div className="pb-6">
                {playlistSearch.isPending && <ScreenReaderStatus>Searching for playlists…</ScreenReaderStatus>}
                <MediaGrid>
                  {playlistSearch.isPending
                    ? [0, 1, 2, 3].map((card) => (
                        <div key={card} className={playlistCardLayout} aria-hidden="true">
                          <div className="skeleton-pulse aspect-square w-full rounded-md" />
                          <TextSkeletonLine barClassName="w-3/4" />
                          <TextSkeletonLine barClassName="w-1/2" className={playlistCardSubtitle} />
                        </div>
                      ))
                    : playlists.map((playlist) => (
                        <PlaylistSearchCard
                          key={playlist.url}
                          playlist={playlist}
                          previewCount={playlistCounts[playlist.url]}
                          onPick={onPickPlaylist}
                        />
                      ))}
                </MediaGrid>
              </div>
            </ScrollArea>
          )}
        </TabsContent>
      ))}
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
  previewCount,
  onPick,
  className,
}: {
  playlist: FoundPlaylist
  previewCount: ReturnType<typeof usePlaylistPreviewCounts>[FoundPlaylist['url']]
  onPick: (playlist: FoundPlaylist) => void
  className?: string
}) {
  const trackCount = playlist.trackCount ?? previewCount ?? null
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
        <SourceCover
          source={webCoverSource(playlist.coverUrl)}
          fallbackKind="playlist"
          className="w-full shadow-lg shadow-black/40"
        />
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
        onClick={() => onPick(playlist)}
        className="absolute inset-0 cursor-pointer rounded-md outline-none focus-visible:ring-1 focus-visible:ring-ring/50"
      />
    </div>
  )
}

function EmptySearchResults() {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center">
      <TumbleweedMessage captionInFlow>Nothing Found</TumbleweedMessage>
    </div>
  )
}

function useDownloadErrorToast(error: Error | null) {
  const reported = useRef<Error | null>(null)
  useEffect(() => {
    if (error === null || reported.current === error) return
    reported.current = error
    reportError(error)
  }, [error])
}

function SongSearchResults({
  onQueued,
  scroll: { positions, source, selectedUrl, checkBatch },
  query,
  search,
  songs,
  origin,
  onPick,
}: {
  query: string
  scroll: SearchScroll
  onQueued: (song: FoundSong) => void
  search: UseInfiniteQueryResult<InfiniteData<SongSearchPage>>
  songs: FoundSong[]
  origin: Origin
  onPick: (found: FoundSong) => void
}) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null)
  const attachViewport = useCallback((element: HTMLDivElement | null) => {
    viewportRef.current = element
    setScrollElement(element)
  }, [])
  const endRef = useRef<HTMLDivElement>(null)
  const { fetchNextPage, hasNextPage, isFetching, isFetchNextPageError, isPlaceholderData } = search
  useDownloadErrorToast(isFetching ? null : search.error)
  const canLoadMore = hasNextPage && !isFetching && !isFetchNextPageError && !isPlaceholderData
  useLayoutEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    viewport.scrollTop = positions.get(source) ?? 0
    return () => { positions.set(source, viewport.scrollTop) }
  }, [query, source, positions, search.isPending])
  useEffect(() => {
    const viewport = viewportRef.current
    const end = endRef.current
    if ((!checkBatch && !canLoadMore) || viewport === null || end === null) return
    let cancel: (() => void) | undefined

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return
        observer.disconnect()
        if (checkBatch) cancel = checkBatch()
        else void fetchNextPage({ cancelRefetch: false })
      },
      { root: viewport, rootMargin: '0px 0px 160px' },
    )
    observer.observe(end)
    return () => {
      observer.disconnect()
      cancel?.()
    }
  }, [canLoadMore, checkBatch, fetchNextPage, search.data, source])
  if (search.isError && !isFetchNextPageError) return <CollectionLookupError retry={() => void search.refetch()} />
  if (search.isSuccess && !isPlaceholderData && songs.length === 0 && !checkBatch && !hasNextPage)
    return <EmptySearchResults />
  return (
    <ScrollArea
      key={source}
      viewportRef={attachViewport}
      className={cn('min-h-0 flex-1 transition-opacity', isPlaceholderData && 'opacity-60')}
    >
      <div className="@container/results flex min-w-0 flex-col gap-0.5 px-4 pb-6">
        {search.isPending && <SongResultSkeletons matchLibraryRowSize />}
        {songs.length > 0 && (
          <SongResultsTable
            viewport={scrollElement}
            selectedUrl={selectedUrl}
            onQueued={onQueued}
            songs={songs}
            origin={origin}
            onPick={onPick}
          />
        )}
        {(checkBatch || hasNextPage) && <div ref={endRef} className="h-px" aria-hidden="true" />}
        {(checkBatch || search.isFetchingNextPage) && (
          <SongResultSkeletons matchLibraryRowSize label="Loading more results…" />
        )}
        {isFetchNextPageError && !search.isFetchingNextPage && (
          <div className="flex items-center justify-end px-2 py-3">
            <Button type="button" variant="secondary" onClick={() => void fetchNextPage({ cancelRefetch: false })}>
              Retry
            </Button>
          </div>
        )}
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
    <DialogFooter className="mt-2 grid rounded-lg border-t-0 bg-surface shadow-none grid-cols-[minmax(0,30%)_minmax(0,40%)_minmax(0,30%)] items-center gap-0 px-4 py-3">
      <div className="flex min-w-0 items-center gap-3 pr-3">
        <FoundSongCover song={song} className="size-12" />
        <PlayerTrackText title={song.title} artists={song.artists.length > 0 ? song.artists.join(', ') : null} />
      </div>
      <div className="flex min-w-0 flex-col items-center gap-1">
        <div className="flex items-center gap-4">
          <PreviewStepButton label="Previous" song={before} />
          <Button
            type="button"
            variant="light"
            size="icon"
            aria-label={status === 'playing' ? 'Pause' : 'Play'}
            onClick={() => (status === 'playing' ? pausePreview() : void playPreview(song))}
          >
            <PreviewIcon status={status} />
          </Button>
          <PreviewStepButton label="Next" song={after} />
        </div>
        <PreviewSeek key={song.videoUrl} />
      </div>
      <div className="flex justify-end">
        <VolumeControl />
      </div>
    </DialogFooter>
  )
}

function PreviewStepButton({ label, song }: { label: 'Previous' | 'Next'; song: FoundSong | undefined }) {
  const Icon = label === 'Previous' ? SkipBackIcon : SkipForwardIcon
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      aria-label={label}
      disabled={song === undefined}
      onClick={() => song !== undefined && void playPreview(song)}
    >
      <Icon className="fill-current" />
    </Button>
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
  if (preparing) return searching ? <DownloadLookupSkeleton matchLibraryRowSize /> : null
  if (failed !== undefined)
    return (
      <DialogBody className="pt-0">
        <InlineNote icon={<CircleAlertIcon className="text-destructive" />}>
          Setting up downloads failed: {failed}
        </InlineNote>
        <Button type="button" variant="secondary" className="mt-3" onClick={retry}>
          Retry
        </Button>
      </DialogBody>
    )
  return null
}

function SongPanel({
  halftone,
  song,
  source,
  origin,
  onClose,
  onQueued,
}: {
  halftone: ReturnType<typeof usePanelHalftone>
  song: FoundSong
  source: SearchSource
  origin: Origin
  onClose: () => void
  onQueued: () => void
}) {
  const audioQuery = useQuery(queries.downloadSongAudio(song.videoUrl))
  const { data: audio, isPending: loadingAudio } = audioQuery
  useDownloadErrorToast(audioQuery.isFetching ? null : audioQuery.error)
  const [folder, setFolder] = useState(originFolder(origin))
  const [playlistIds, setPlaylistIds] = useState(() => originPlaylists(origin))
  const { data: check } = useQuery(queries.downloadFolder(folder))
  const { start, starting } = useDownloadStart(
    mutations.startDownload(song.videoUrl, {
      resolveMissingArtists: source === 'youtubeMusic',
    }),
  )
  const { data: downloading } = useQuery({
    ...queries.downloads(),
    select: (downloads) => downloads.some((d) => d.videoUrl === song.videoUrl && isActiveDownload(d.stage)),
  })
  const disabled = starting || downloading || !check || check.kind === 'overlaps'
  const cover = webCoverSource(song.cover?.full)
  const fields = [
    ['Source', serviceNames[source]],
    ['Album', song.album || audio?.album || (loadingAudio ? <span className="skeleton-pulse block h-3 w-24 rounded-full" /> : null)],
    ['Duration', song.durationMs === null ? null : formatClock(song.durationMs)],
    ['Bitrate', loadingAudio && song.bitrate == null
      ? <span className="skeleton-pulse block h-3 w-16 rounded-full" />
      : bitrateText(audio?.bitrate ?? song.bitrate)],
    ['Format', audio?.format.toUpperCase() ?? (source === 'youtubeMusic' ? null : 'MP3')],
    ['Size', audio?.sizeBytes == null ? null : formatBytes(audio.sizeBytes)],
  ] as const
  return (
    <aside
      aria-label="Song info"
      className="[--playlist-width:min(6rem,30%)] fixed inset-x-2 bottom-2 z-30 flex h-4/5 animate-in flex-col overflow-hidden rounded-lg bg-card shadow-2xl slide-in-from-bottom @min-[840px]/content:absolute @min-[840px]/content:right-0 @min-[840px]/content:bottom-0 @min-[840px]/content:left-auto @min-[840px]/content:h-full @min-[840px]/content:w-[360px] @min-[840px]/content:slide-in-from-bottom-0 @min-[840px]/content:slide-in-from-right"
    >
      <div className="flex shrink-0 items-center justify-between border-b px-5 py-3">
        <h2 className="text-xl font-bold">Song info</h2>
        <Button type="button" aria-label="Close song info" variant="ghost" size="icon" onClick={onClose}>
          <XIcon />
        </Button>
      </div>
      <DialogForm
        className="flex-1"
        onSubmit={() => {
          if (!disabled) start(foundDownloadRequest(song, folder, playlistIds), { onSuccess: onQueued })
        }}
      >
        <ScrollArea className="min-h-0 flex-1">
          <div className="relative isolate flex flex-col items-center gap-2 overflow-hidden px-6 py-5 text-center">
            {cover !== null && (
              <>
                <SourceCover
                  source={cover}
                  className="absolute inset-0 -z-10 size-full scale-125 opacity-60 blur-2xl"
                />
                <div className="absolute inset-0 -z-10 bg-linear-to-b from-card/10 to-card" />
                <Halftone isolated={halftone} className="text-card" />
              </>
            )}
            <SourceCover source={cover} className="mb-1 size-36 shadow-xl" />
            <h3 className="text-xl font-semibold break-words">{song.title}</h3>
            <p className="text-sm text-muted-foreground">{song.artists.join(', ')}</p>
          </div>
          <div className="flex flex-col gap-5 px-5 pb-5">
            <dl className="grid gap-2 text-sm">
              {fields.map(
                ([name, value]) =>
                  value != null && (
                    <div key={name} className="flex justify-between gap-4">
                      <dt className="text-muted-foreground">{name}</dt>
                      <dd className="min-w-0 text-right break-words tabular-nums">{value}</dd>
                    </div>
                  ),
              )}
            </dl>
            <DownloadDestination
              origin={origin}
              folder={folder}
              check={check}
              playlistIds={playlistIds}
              onFolder={setFolder}
              onPlaylists={setPlaylistIds}
            />
          </div>
        </ScrollArea>
        <DialogFooter className="px-4">
          <Button type="submit" className="w-full" disabled={disabled}>
            <DownloadIcon />
            Download
          </Button>
        </DialogFooter>
      </DialogForm>
    </aside>
  )
}

function DownloadDestination({
  origin,
  folder,
  check,
  playlistIds,
  onFolder,
  onPlaylists,
}: {
  origin: Origin
  folder: DownloadRequest['folder']
  check: FolderCheck | undefined
  playlistIds: PlaylistId[]
  onFolder: (folder: DownloadRequest['folder']) => void
  onPlaylists: (ids: PlaylistId[]) => void
}) {
  return (
    <>
      <PlaylistPicker selected={playlistIds} onChange={onPlaylists} />
      <Section title="Save to">
        <DownloadFolderPicker
          type="button"
          path={check?.path}
          title="Save the song to"
          onChange={onFolder}
          onReset={folder !== null && !('folder' in origin) ? () => onFolder(null) : undefined}
        />
        {check !== undefined && <FolderNote check={check} />}
      </Section>
    </>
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
  const sourceUrl = preview.service === 'spotify' ? link : (found?.videoUrl ?? preview.videoUrl)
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
    cover: webCoverSource(coverUrl),
    folder: originFolder(origin),
    playlistIds: originPlaylists(origin),
  }
  const { title, artists, folder, playlistIds } = form
  const edit = (changes: Partial<DownloadRequest>) =>
    updateDraft((current) => ({ ...(current?.videoUrl === form.videoUrl ? current : form), ...changes }))
  const { start, starting } = useDownloadStart(mutations.startDownload(form.videoUrl))
  const { data: downloading = false } = useQuery({
    ...queries.downloads(),
    select: (downloads) =>
      downloads.some((d) => (d.videoUrl === sourceUrl || d.videoUrl === preview.videoUrl) && isActiveDownload(d.stage)),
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
    <DialogForm
      className="flex-1"
      onSubmit={() => {
        if (downloadDisabled) return
        start(form, { onSuccess: onDone })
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
          <Section title="Bitrate">
            <span className="text-sm">{bitrateText(preview.audio.bitrate)}</span>
          </Section>
          <DownloadDestination
            origin={origin}
            folder={folder}
            check={check}
            playlistIds={playlistIds}
            onFolder={(folder) => edit({ folder })}
            onPlaylists={(playlistIds) => edit({ playlistIds })}
          />
        </div>
      </ScrollArea>
    </DialogForm>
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
      return <InlineNote icon={<CircleCheckIcon className="text-primary" />}>In your library</InlineNote>
    case 'willBeAdded':
      return <InlineNote icon={<FolderPlusIcon />}>This folder will be added to your library</InlineNote>
    case 'overlaps':
      return (
        <InlineNote icon={<CircleAlertIcon className="text-destructive" />}>
          This folder contains {check.existing}, which is already in your library; pick that folder or one inside it
        </InlineNote>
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
      <div className="grid grid-cols-[repeat(auto-fill,minmax(var(--playlist-width,7.5rem),1fr))] gap-1">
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
