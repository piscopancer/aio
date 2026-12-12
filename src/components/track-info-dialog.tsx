import { useQuery } from '@tanstack/react-query'
import { revealItemInDir } from '@tauri-apps/plugin-opener'
import {
  AudioLinesIcon,
  ChevronDownIcon,
  CircleDashedIcon,
  ClockIcon,
  CpuIcon,
  FileAudioIcon,
  FileBoxIcon,
  FolderOpenIcon,
  GaugeIcon,
  HardDriveIcon,
  ImageIcon,
  ListFilterIcon,
  ListVideoIcon,
  Minimize2Icon,
  ScalingIcon,
  SlidersHorizontalIcon,
  type LucideIcon,
} from 'lucide-react'
import { type ReactNode, useId, useState } from 'react'
import type { AudioStreamInfo, Track, TrackFileInfo } from '@/bindings'
import { ArtistLinkList } from '@/components/artist-menu'
import { Cover } from '@/components/cover'
import { CoverGradient } from '@/components/cover-gradient'
import { Halftone } from '@/components/halftone'
import { Hint } from '@/components/hint'
import { Marquee } from '@/components/marquee'
import { OverlayBadge } from '@/components/overlay-badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ScrollArea } from '@/components/ui/scroll-area'
import { ActiveTabPill, tabPillClass, tabPillListClass } from '@/components/ui/tab-pills'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { reportError } from '@/lib/errors'
import { formatBytes, formatClock, plural } from '@/lib/format'
import { queries } from '@/lib/query'
import { cn } from '@/lib/utils'

const compressionLabels = {
  lossy: 'Lossy',
  lossless: 'Lossless',
  uncompressed: 'Uncompressed',
} as const satisfies Record<NonNullable<AudioStreamInfo['compression']>, string>
const bitrateModeLabels = {
  constant: 'Constant (CBR)',
  variable: 'Variable (VBR)',
} as const satisfies Record<NonNullable<AudioStreamInfo['bitrateMode']>, string>

const arrowClass = 'mx-auto size-4 text-muted-foreground'
const propertyRowsClass = 'divide-y divide-border'
const coverFrameClass = 'aspect-square w-[clamp(9rem,16vw,12rem)] max-w-full rounded-md'

/** Local audio properties for the song whose context menu opened the card. */
export function TrackInfoDialog({ track, onClose }: { track: Track; onClose: () => void }) {
  const info = useQuery(queries.trackFileInfo(track.id))
  const loading = info.isPending || (info.isFetching && !info.isFetchedAfterMount)
  const properties = info.isSuccess ? info.data : undefined
  const embeddedCover = properties?.embeddedCover

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="h-dvh w-[calc(100%-2rem)] max-w-[600px]" aria-describedby={undefined}>
        <DialogHeader className={loading ? 'invisible' : undefined}>
          <DialogTitle>Song info</DialogTitle>
        </DialogHeader>
        <ScrollArea className="min-h-0 flex-1" aria-busy={loading}>
          <div className="relative isolate flex flex-col items-center gap-3 overflow-hidden px-6 pt-6 pb-5 text-center">
            {track.cover !== null && <CoverGradient cover={track.cover} />}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 -z-10 bg-linear-to-b from-card/10 via-card/25 via-55% to-card"
            />
            {track.cover !== null && <Halftone isolated className="text-card" />}
            {loading ? (
              <>
                <div aria-hidden className={cn(coverFrameClass, 'skeleton-pulse')} />
                <div aria-hidden className="w-full">
                  <div className="flex h-lh items-center justify-center text-xl">
                    <div className="skeleton-pulse h-[1em] w-3/5 rounded-sm" />
                  </div>
                  {track.artists.length > 0 && (
                    <div className="flex h-lh items-center justify-center text-sm">
                      <div className="skeleton-pulse h-[1em] w-2/5 rounded-sm" />
                    </div>
                  )}
                </div>
              </>
            ) : (
              <>
                <div className={cn(coverFrameClass, 'relative overflow-hidden shadow-xl')}>
                  <Cover src={track.cover} kind="track" className="size-full" />
                  {embeddedCover != null && (
                    <OverlayBadge
                      placement="bottom-right"
                      className="pointer-events-auto h-auto flex-col items-start gap-1 rounded-md bg-surface/90 px-2.5 py-1.5 text-sm leading-tight"
                    >
                      {embeddedCover.format !== null && (
                        <InlineValue icon={ImageIcon} description="The image format of the embedded artwork.">
                          {embeddedCover.format}
                        </InlineValue>
                      )}
                      {embeddedCover.dimensions !== null && (
                        <InlineValue
                          icon={ScalingIcon}
                          description="The width and height of the embedded artwork in pixels."
                        >
                          {embeddedCover.dimensions.join(' × ')}
                        </InlineValue>
                      )}
                      <InlineValue
                        icon={HardDriveIcon}
                        description="The amount of file space used by the embedded artwork."
                      >
                        {formatBytes(Number(embeddedCover.sizeBytes))}
                      </InlineValue>
                    </OverlayBadge>
                  )}
                </div>
                <div className="w-full break-words">
                  <p className="text-xl font-semibold">{track.title}</p>
                  {track.artists.length > 0 && (
                    <p className="text-sm text-muted-foreground">
                      <ArtistLinkList artists={track.artists} onNavigate={onClose} />
                    </p>
                  )}
                </div>
              </>
            )}
          </div>
          {!loading && (
            <div className="flex flex-col gap-4 px-6 pb-6">
              <FileProperties info={properties} path={track.path} />
              {properties !== undefined && <AudioProperties info={properties} />}
            </div>
          )}
        </ScrollArea>
      </DialogContent>
    </Dialog>
  )
}

function FileProperties({ info, path }: { info: TrackFileInfo | undefined; path: Track['path'] }) {
  const extension = info?.extension?.toLowerCase()

  return (
    <section aria-label="File" className="rounded-xl border bg-surface px-3 py-1">
      <dl className={propertyRowsClass}>
        <Field
          icon={FolderOpenIcon}
          label="Path"
          value={
            <Hint label="Show in Explorer">
              <button
                type="button"
                className="group inline-block max-w-full cursor-pointer text-left align-middle"
                aria-label={`Show in Explorer: ${path}`}
                onClick={() => void revealItemInDir(path).catch(reportError)}
              >
                <Marquee play="always">
                  <span className="group-hover:underline">{path}</span>
                </Marquee>
              </button>
            </Hint>
          }
        />
        {info !== undefined && (
          <>
            <Field
              icon={FileBoxIcon}
              description="The file format that holds the audio and metadata."
              label="Container"
              value={info.container}
            />
            <Field
              icon={FileAudioIcon}
              description="The suffix at the end of the filename."
              label="Extension"
              value={extension === undefined ? null : `.${extension}`}
            />
            <Field
              icon={HardDriveIcon}
              description="The size of the complete file, including audio and metadata."
              label="File size"
              value={formatBytes(Number(info.sizeBytes))}
            />
          </>
        )}
      </dl>
    </section>
  )
}

function AudioProperties({ info }: { info: TrackFileInfo }) {
  const [activeStream, setActiveStream] = useState(() => String(info.defaultAudioStreamIndex))
  const tabPillId = useId()

  return (
    <Tabs value={activeStream} onValueChange={setActiveStream} className="gap-3 rounded-xl border bg-surface p-3">
      <TabsList aria-label="Audio streams" className={cn(tabPillListClass, 'flex-wrap self-start')}>
        {info.audioStreams.map(({ index }, position) => {
          const value = String(index)
          return (
            <TabsTrigger
              key={index}
              value={value}
              disabled={info.audioStreams.length === 1}
              className={cn(tabPillClass, 'py-0 disabled:pointer-events-none data-[state=active]:bg-transparent')}
            >
              {activeStream === value && <ActiveTabPill layoutId={tabPillId} />}
              Track {position + 1}
            </TabsTrigger>
          )
        })}
      </TabsList>
      {info.audioStreams.map((stream) => (
        <TabsContent key={stream.index} value={String(stream.index)}>
          <div className="flex flex-col gap-3">
            <ChapterTimeline
              chapters={info.chapters}
              durationMs={stream.durationMs ?? info.durationMs}
              fileDurationMs={info.durationMs}
            />
            <SignalFlow stream={stream} />
          </div>
        </TabsContent>
      ))}
    </Tabs>
  )
}

function ChapterTimeline({
  chapters,
  durationMs,
  fileDurationMs,
}: {
  chapters: TrackFileInfo['chapters']
  durationMs: TrackFileInfo['durationMs']
  fileDurationMs: TrackFileInfo['durationMs']
}) {
  const timelineDurationMs = fileDurationMs || durationMs
  const markers = timelineDurationMs > 0 ? chapters?.filter(({ startMs }) => startMs <= timelineDurationMs) : undefined
  const timeline = markers?.length ? (
    <div className="relative my-1 h-1.5 w-full rounded-full bg-surface-hover">
      {markers.map(({ startMs, title }, index) => {
        const time = formatClock(startMs)
        return (
          <Hint key={`${startMs}-${index}`} label={title ? `${title} · ${time}` : time}>
            <span
              tabIndex={0}
              role="img"
              aria-label={title ? `${title}, ${time}` : time}
              className="absolute top-1/2 z-0 grid size-3 -translate-1/2 place-items-center rounded-full outline-none hover:z-10 focus-visible:z-10 focus-visible:ring-1 focus-visible:ring-ring"
              style={{ left: `${(startMs / timelineDurationMs) * 100}%` }}
            >
              <span className="size-2 rounded-full border border-foreground/60 bg-surface" />
            </span>
          </Hint>
        )
      })}
    </div>
  ) : undefined

  return (
    <dl className={propertyRowsClass}>
      <Field
        icon={ClockIcon}
        description="The total playback time."
        label="Duration"
        value={formatClock(durationMs)}
        details={timeline}
      />
      {chapters !== null && (
        <Field icon={ListVideoIcon} label="Chapters" value={<ChapterListPopover chapters={chapters} />} />
      )}
    </dl>
  )
}

function ChapterListPopover({ chapters }: { chapters: NonNullable<TrackFileInfo['chapters']> }) {
  const count = plural(chapters.length, 'chapter')

  return (
    <Popover>
      <Hint label="The number of timestamped sections stored in the file.">
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            className="h-auto border bg-surface-hover/45 px-3 py-2 font-normal text-foreground hover:bg-surface-hover aria-expanded:bg-surface-hover"
          >
            {count}
          </Button>
        </PopoverTrigger>
      </Hint>
      <PopoverContent
        side="top"
        align="center"
        aria-label="Chapters"
        className="w-72 max-w-(--radix-popover-content-available-width)"
      >
        {chapters.length === 0 ? (
          <p className="px-2 py-1.5 text-center text-sm text-muted-foreground">{count}</p>
        ) : (
          <ScrollArea viewportClassName="max-h-[min(16rem,calc(var(--radix-popover-content-available-height)_-_1rem))]">
            <ol className="grid grid-cols-[auto_minmax(0,1fr)] gap-y-0.5">
              {chapters.map(({ startMs, title }, index) => (
                <li
                  key={`${startMs}-${index}`}
                  className="col-span-full grid grid-cols-subgrid items-start gap-x-3 px-2 py-1.5 text-sm"
                >
                  <span className="tabular-nums">{formatClock(startMs)}</span>
                  <span className="wrap-anywhere">{title}</span>
                </li>
              ))}
            </ol>
          </ScrollArea>
        )}
      </PopoverContent>
    </Popover>
  )
}

function SignalFlow({ stream }: { stream: AudioStreamInfo }) {
  const {
    bitDepth,
    sampleRateHz,
    channels,
    channelLayout,
    codec,
    codecProfile,
    compression,
    encoder,
    bitrateMode,
    bitrateKbps,
  } = stream
  const resolution = [
    bitDepth === null ? null : `${bitDepth} bit`,
    sampleRateHz === null ? null : `${(sampleRateHz / 1_000).toLocaleString()} kHz`,
  ]
    .filter(Boolean)
    .join(' / ')
  const hasInput = channels !== null || channelLayout !== null || resolution !== ''
  const hasEncoding = [codec, codecProfile, compression, encoder, bitrateMode].some((value) => value !== null)
  if (!hasInput && !hasEncoding && bitrateKbps === null) return null

  return (
    <div className="flex flex-col gap-1">
      {hasInput && (
        <FlowCard title="Input">
          <dl className={propertyRowsClass}>
            <Field
              icon={CircleDashedIcon}
              label="Channels"
              description="The number of audio channels in a stream."
              value={channels}
            />
            <Field
              icon={AudioLinesIcon}
              label="Channel layout"
              description="How channels are assigned to speaker positions."
              value={channelLayout}
            />
            <Field
              icon={ScalingIcon}
              label="Bit depth / Sample rate"
              description="Bits per audio sample and the number of samples per second."
              value={resolution || null}
            />
          </dl>
        </FlowCard>
      )}
      {hasInput && hasEncoding && <ChevronDownIcon aria-hidden="true" className={arrowClass} />}
      {hasEncoding && (
        <FlowCard title="Encoding">
          <dl className={propertyRowsClass}>
            <Field
              icon={FileAudioIcon}
              label="Codec"
              description="The method used to encode the audio."
              value={codec}
            />
            <Field
              icon={SlidersHorizontalIcon}
              label="Bitrate mode"
              description="Whether the bitrate stays constant or changes during playback."
              value={bitrateMode === null ? null : bitrateModeLabels[bitrateMode]}
            />
            <Field
              icon={ListFilterIcon}
              label="Codec profile"
              description="The set of features used within the codec."
              value={codecProfile}
            />
            <Field
              icon={Minimize2Icon}
              label="Compression"
              description="Whether the audio is uncompressed or compressed with or without loss."
              value={compression === null ? null : compressionLabels[compression]}
            />
            <Field icon={CpuIcon} label="Encoder" description="The software that encoded the audio." value={encoder} />
          </dl>
        </FlowCard>
      )}
      {bitrateKbps !== null && (
        <>
          {(hasInput || hasEncoding) && <ChevronDownIcon aria-hidden="true" className={arrowClass} />}
          <FlowCard title="Output">
            <dl>
              <Field
                icon={GaugeIcon}
                label="Bitrate"
                description="The amount of audio data per second."
                value={`${bitrateKbps.toLocaleString()} kbps`}
              />
            </dl>
          </FlowCard>
        </>
      )}
    </div>
  )
}

function FlowCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2 rounded-lg border bg-card p-3">
      <h3 className="text-center text-sm font-semibold">{title}</h3>
      {children}
    </section>
  )
}

function Field({
  icon: Icon,
  label,
  description,
  value,
  details,
}: {
  icon: LucideIcon
  label: string
  description?: string
  value: ReactNode
  details?: ReactNode
}) {
  if (value === null) return null

  return (
    <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-center gap-3 py-2 text-sm">
      <Hint label={description}>
        <dt className="flex min-w-0 items-center gap-2 text-muted-foreground">
          <Icon aria-hidden="true" className="size-4 shrink-0" />
          <span className="wrap-anywhere">{label}</span>
        </dt>
      </Hint>
      <dd className="min-w-0 text-right wrap-anywhere tabular-nums">{value}</dd>
      {details !== undefined && <dd className="col-span-full">{details}</dd>}
    </div>
  )
}

function InlineValue({
  icon: Icon,
  description,
  children,
}: {
  icon: LucideIcon
  description: string
  children: ReactNode
}) {
  return (
    <Hint label={description}>
      <span className="inline-flex items-center gap-1.5">
        <Icon aria-hidden="true" className="size-[1em] shrink-0 text-muted-foreground" />
        {children}
      </span>
    </Hint>
  )
}
