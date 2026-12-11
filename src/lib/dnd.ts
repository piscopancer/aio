import type { DOMAttributes, DragEvent as ReactDragEvent, PointerEvent as ReactPointerEvent } from 'react'
import type { DragArtwork, FileDragSource, PlaybackContext, Playlist, Track, TrackId } from '@/bindings'
import { reportError } from '@/lib/errors'
import { coverSrc } from '@/lib/format'
import { commands, unwrap } from '@/lib/ipc'
import { contextKey } from '@/lib/player'
import { queries, queryClient } from '@/lib/query'

/** Drag payload type of a library track, accepted by playlists in the sidebar and by playlist rows. */
const TRACK_MIME = 'application/x-aio-track'

const DRAG_COVER_SIDE = 64
const MAX_DRAG_COVERS = 4

type NativeDrag = { kind: 'track'; id: TrackId } | { kind: 'collection' | 'pin' }

export type DragCollection = Extract<PlaybackContext, { kind: 'album' | 'artist' | 'playlist' | 'genre' }>

type DragFiles = { source: FileDragSource; artwork: DragArtwork }
type ReadDragFiles = () => DragFiles | Promise<DragFiles>
type DragSourceHandlers = Pick<DOMAttributes<HTMLElement>, 'onDragStart'>
type WarmDrag = {
  element: HTMLElement
  gesture: string
  files: DragFiles | Promise<DragFiles>
  collectionKey: ReturnType<typeof contextKey> | undefined
}

let nativeDrag: NativeDrag | undefined
let warmed: WarmDrag | undefined

const carriesFiles = (transfer: DataTransfer | null) => transfer?.types.includes('Files') === true
export const supportsFileDrag = () => navigator.userAgent.includes('Windows')

function dragFiles(tracks: readonly Pick<Track, 'id'>[], artwork: DragArtwork) {
  return {
    source: { kind: 'tracks', ids: tracks.map(({ id }) => id) },
    artwork,
  } satisfies DragFiles
}

function hasDragFiles({ source }: DragFiles) {
  return source.kind === 'playlist' || source.ids.length > 0
}

function warmDrag(element: HTMLElement, files: WarmDrag['files'], collectionKey?: WarmDrag['collectionKey']) {
  const warm = { element, gesture: crypto.randomUUID(), files, collectionKey }
  warmed = warm
  const prepare = (data: DragFiles) => {
    warm.files = data
    if (warmed !== warm || !hasDragFiles(data)) return undefined
    return unwrap(commands.prepareTrackDrag(data.source, data.artwork, warm.gesture))
  }
  const pending = 'source' in files ? prepare(files) : files.then(prepare)
  void pending?.catch(() => undefined)
}

function sameTrackFiles(first: DragFiles, second: ReturnType<typeof dragFiles>) {
  const { source } = first
  return (
    source.kind === 'tracks' &&
    first.artwork.grid === second.artwork.grid &&
    first.artwork.covers.length === second.artwork.covers.length &&
    first.artwork.covers.every((cover, index) => cover === second.artwork.covers[index]) &&
    source.ids.length === second.source.ids.length &&
    source.ids.every((id, index) => id === second.source.ids[index])
  )
}

function suppressDragClick() {
  const controller = new AbortController()
  const capture = { capture: true, signal: controller.signal }
  window.addEventListener('pointerdown', () => controller.abort(), capture)
  window.addEventListener(
    'click',
    (event) => {
      if (event.detail === 0) return
      event.preventDefault()
      event.stopPropagation()
      controller.abort()
    },
    capture,
  )
}

export function isNativeTrackDrag(event: ReactDragEvent) {
  return nativeDrag?.kind === 'track' && carriesFiles(event.dataTransfer)
}

/** Copies already rendered cover pixels so the Windows drag can skip decoding album art from disk. */
function loadedCoverPixels(covers: DragArtwork['covers']) {
  const paths = covers.slice(0, MAX_DRAG_COVERS)
  if (paths.length === 0) return null

  const images = new Map(
    Array.from(document.images)
      .filter((image) => image.crossOrigin === 'anonymous' && image.complete && image.naturalWidth > 0)
      .map((image) => [image.currentSrc, image] as const),
  )
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = DRAG_COVER_SIDE
  const context = canvas.getContext('2d')
  if (context === null) return null

  const pixels = []
  for (const path of paths) {
    const url = coverSrc(path)
    const image = url === undefined ? undefined : images.get(new URL(url, document.baseURI).href)
    if (image === undefined || image.naturalHeight === 0) return null

    const { naturalWidth, naturalHeight } = image
    const side = Math.min(naturalWidth, naturalHeight)
    try {
      context.clearRect(0, 0, DRAG_COVER_SIDE, DRAG_COVER_SIDE)
      context.drawImage(
        image,
        (naturalWidth - side) / 2,
        (naturalHeight - side) / 2,
        side,
        side,
        0,
        0,
        DRAG_COVER_SIDE,
        DRAG_COVER_SIDE,
      )
      const { data } = context.getImageData(0, 0, DRAG_COVER_SIDE, DRAG_COVER_SIDE)
      pixels.push(btoa(String.fromCharCode(...data)))
    } catch {
      return null
    }
  }
  return pixels
}

/** Hands a gesture already recognized by the WebView over to Windows for file dragging. */
function startNativeDrag(
  source: NativeDrag,
  prepared: WarmDrag | undefined,
  readFiles: ReadDragFiles,
  onEnd?: () => void,
) {
  if (nativeDrag !== undefined) return false

  warmed = undefined
  nativeDrag = source
  suppressDragClick()
  const preventFileNavigation = (drop: DragEvent) => {
    if (carriesFiles(drop.dataTransfer)) drop.preventDefault()
  }
  document.addEventListener('drop', preventFileNavigation, true)
  const drag = (files: DragFiles) => {
    if (!hasDragFiles(files)) return undefined
    const pixels = loadedCoverPixels(files.artwork.covers)
    return unwrap(commands.dragTrackFiles(files.source, files.artwork, prepared?.gesture ?? null, pixels))
  }
  const files = prepared?.files ?? readFiles()
  const result = 'source' in files ? Promise.resolve(drag(files)) : files.then(drag)
  void result
    .catch(reportError)
    .finally(() => {
      nativeDrag = undefined
      document.removeEventListener('drop', preventFileNavigation, true)
      onEnd?.()
    })
  return true
}

function trackFiles(tracks: readonly Pick<Track, 'id' | 'cover'>[]) {
  const covers = tracks
    .map(({ cover }) => cover)
    .filter((cover) => cover !== null)
    .slice(0, MAX_DRAG_COVERS)
  return dragFiles(tracks, { kind: 'track', covers, grid: covers.length > 1 })
}

function warmTrackDrag(element: HTMLElement, tracks: Parameters<typeof trackFiles>[0]) {
  if (supportsFileDrag() && nativeDrag === undefined && tracks.length > 0) {
    warmDrag(element, trackFiles(tracks))
  }
}

function clearWarmDrag(element: HTMLElement) {
  if (warmed?.element === element) warmed = undefined
}

function startTrackDrag(
  event: ReactDragEvent<HTMLElement>,
  id: TrackId,
  tracks: readonly Pick<Track, 'id' | 'cover'>[],
  onEnd?: () => void,
) {
  if (tracks.length > 0 && supportsFileDrag()) {
    event.preventDefault()
    const files = trackFiles(tracks)
    const prepared =
      warmed?.element === event.currentTarget && 'source' in warmed.files && sameTrackFiles(warmed.files, files)
        ? warmed
        : undefined
    return startNativeDrag({ kind: 'track', id }, prepared, () => files, onEnd)
  }

  event.dataTransfer.setData(TRACK_MIME, String(id))
  event.dataTransfer.effectAllowed = 'copyMove'
  return true
}

export function trackDragProps(
  track: Pick<Track, 'id'>,
  getTracks: () => Parameters<typeof trackFiles>[0],
  onStart?: () => void,
  onEnd?: () => void,
) {
  return {
    draggable: true,
    onPointerEnter: ({ currentTarget, pointerType, buttons }: ReactPointerEvent<HTMLElement>) => {
      if (pointerType === 'mouse' && buttons === 0) warmTrackDrag(currentTarget, getTracks())
    },
    onPointerLeave: ({ currentTarget }: ReactPointerEvent<HTMLElement>) => clearWarmDrag(currentTarget),
    onDragStart: (event: ReactDragEvent<HTMLElement>) => {
      if (startTrackDrag(event, track.id, getTracks(), onEnd)) onStart?.()
    },
  }
}

/** Whether the drag carries a track; the payload itself is readable only on drop. */
export function carriesTrack(event: ReactDragEvent) {
  return isNativeTrackDrag(event) || event.dataTransfer.types.includes(TRACK_MIME)
}

function playlistFiles({ id, ownCover, songCovers }: Pick<Playlist, 'id' | 'ownCover' | 'songCovers'>): DragFiles {
  return {
    source: { kind: 'playlist', id },
    artwork: {
      kind: 'playlist',
      covers: ownCover === null ? songCovers : [ownCover],
      grid: ownCover === null,
    },
  }
}

function collectionFiles(collection: DragCollection) {
  const { kind } = collection
  const meta = { inline: true }
  switch (kind) {
    case 'album':
      return queryClient.fetchQuery({ ...queries.album(collection.id), meta }).then(({ album, tracks }) =>
        dragFiles(tracks, { kind, covers: album.cover === null ? [] : [album.cover], grid: false }),
      )
    case 'artist':
      return queryClient.fetchQuery({ ...queries.artist(collection.id), meta }).then(({ artist, tracks }) =>
        dragFiles(tracks, { kind, covers: artist.cover === null ? [] : [artist.cover], grid: false }),
      )
    case 'playlist': {
      const { id } = collection
      const detail = queries.playlist(id)
      const playlist =
        queryClient.getQueryData(queries.playlists().queryKey)?.find((item) => item.id === id) ??
        queryClient.getQueryData(detail.queryKey)?.playlist
      return playlist === undefined
        ? queryClient.fetchQuery({ ...detail, meta }).then((data) => playlistFiles(data.playlist))
        : playlistFiles(playlist)
    }
    case 'genre':
      return queryClient.fetchQuery({ ...queries.genreTracks(collection.name), meta }).then((tracks) => {
        const genre = queryClient.getQueryData(queries.genres().queryKey)?.find(({ name }) => name === collection.name)
        return dragFiles(tracks, { kind, covers: genre?.covers ?? [], grid: false })
      })
  }
}

export function startCollectionDrag(
  event: ReactDragEvent<HTMLElement>,
  collection: DragCollection,
  onPinDragEnd?: () => void,
) {
  event.preventDefault()
  const prepared =
    warmed?.element === event.currentTarget && warmed.collectionKey === contextKey(collection) ? warmed : undefined
  return startNativeDrag(
    { kind: onPinDragEnd === undefined ? 'collection' : 'pin' },
    prepared,
    () => collectionFiles(collection),
    onPinDragEnd,
  )
}

export function collectionDragProps(
  collection: DragCollection,
  hasTracks: boolean,
  handlers?: DragSourceHandlers,
) {
  const onDragStart = handlers?.onDragStart
  if (!hasTracks || !supportsFileDrag()) {
    return onDragStart === undefined ? {} : { draggable: true, onDragStart }
  }
  return {
    draggable: true,
    onPointerEnter: ({ currentTarget, pointerType, buttons }: ReactPointerEvent<HTMLElement>) => {
      if (pointerType === 'mouse' && buttons === 0 && nativeDrag === undefined) {
        warmDrag(currentTarget, collectionFiles(collection), contextKey(collection))
      }
    },
    onPointerLeave: ({ currentTarget }: ReactPointerEvent<HTMLElement>) => clearWarmDrag(currentTarget),
    onDragStart: onDragStart ?? ((event: ReactDragEvent<HTMLElement>) => startCollectionDrag(event, collection)),
  }
}

/** Drag payload type of a pinned item being moved among the pinned of its list; the list itself knows which one. */
const PIN_MIME = 'application/x-aio-pin'

export function startPinDrag(event: ReactDragEvent) {
  event.dataTransfer.setData(PIN_MIME, '')
  event.dataTransfer.effectAllowed = 'move'
}

export function isNativePinDrag(event: ReactDragEvent) {
  return nativeDrag?.kind === 'pin' && carriesFiles(event.dataTransfer)
}

export function carriesPin(event: ReactDragEvent) {
  return isNativePinDrag(event) || event.dataTransfer.types.includes(PIN_MIME)
}

export function droppedTrack(event: ReactDragEvent) {
  if (nativeDrag?.kind === 'track' && carriesFiles(event.dataTransfer)) return nativeDrag.id
  const id = Number(event.dataTransfer.getData(TRACK_MIME))
  return Number.isSafeInteger(id) && id > 0 ? id : undefined
}
