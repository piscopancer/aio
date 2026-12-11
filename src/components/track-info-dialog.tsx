import { useQuery } from '@tanstack/react-query'
import { revealItemInDir } from '@tauri-apps/plugin-opener'
import { ClockIcon, FolderOpenIcon, HardDriveIcon, LoaderCircleIcon, type LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import type { Track, TrackFileInfo } from '@/bindings'
import { ArtistLinkList } from '@/components/artist-menu'
import { Cover } from '@/components/cover'
import { CoverGradient } from '@/components/cover-gradient'
import { Halftone } from '@/components/halftone'
import { Hint } from '@/components/hint'
import { OverlayBadge } from '@/components/overlay-badge'
import { pageHeaderCoverSize } from '@/components/page-header'
import { Button } from '@/components/ui/button'
import { Dialog, DialogBody, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { reportError } from '@/lib/errors'
import { formatBytes, formatClock } from '@/lib/format'
import { queries } from '@/lib/query'

const compressionLabels = {
  lossy: 'Lossy',
  lossless: 'Lossless',
  uncompressed: 'Uncompressed',
} as const satisfies Record<NonNullable<TrackFileInfo['compression']>, string>
const bitrateModeLabels = {
  constant: 'Constant (CBR)',
  variable: 'Variable (VBR)',
} as const satisfies Record<NonNullable<TrackFileInfo['bitrateMode']>, string>

/** Local audio properties for the song whose context menu opened the card. */
export function TrackInfoDialog({ track, onClose }: { track: Track; onClose: () => void }) {
  const info = useQuery(queries.trackFileInfo(track.id))
  const properties = !info.isFetching && info.isSuccess ? info.data : undefined
  const embeddedCover = properties?.embeddedCover

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="w-[calc(100%-2rem)] max-w-[600px]" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>Song info</DialogTitle>
        </DialogHeader>
        <DialogBody className="gap-0 px-0 pt-0">
          <div className="relative isolate flex flex-col items-center gap-3 overflow-hidden px-6 pt-6 pb-5 text-center">
            {track.cover !== null && <CoverGradient cover={track.cover} />}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 -z-10 bg-linear-to-b from-card/10 via-card/25 via-55% to-card"
            />
            {track.cover !== null && <Halftone isolated className="text-card" />}
            <div className="relative aspect-square overflow-hidden rounded-md shadow-xl" style={{ width: pageHeaderCoverSize }}>
              <Cover src={track.cover} kind="track" className="size-full" />
              {embeddedCover != null && (
                <OverlayBadge className="pointer-events-auto inset-x-0 bottom-0 h-auto flex-col gap-0 py-1">
                  {embeddedCover.dimensions !== null && (
                    <Hint label="The width and height of the embedded artwork in pixels.">
                      <span>{embeddedCover.dimensions.join(' × ')}</span>
                    </Hint>
                  )}
                  <span className="flex flex-wrap justify-center gap-x-1">
                    {embeddedCover.format && (
                      <Hint label="The image format of the embedded artwork.">
                        <span>{embeddedCover.format}</span>
                      </Hint>
                    )}
                    <Hint label="The amount of file space used by the embedded artwork.">
                      <span>{formatBytes(Number(embeddedCover.sizeBytes))}</span>
                    </Hint>
                  </span>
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
          </div>
          <div className="flex flex-col gap-5 px-6">
            {info.isFetching && (
              <div className="text-muted-foreground" role="status" aria-label="Reading the file…">
                <LoaderCircleIcon className="size-4 animate-spin" />
              </div>
            )}
            {properties !== undefined && <AudioProperties info={properties} />}
            <FileProperties info={properties} path={track.path} />
            {properties !== undefined && <EncodingProperties info={properties} />}
          </div>
        </DialogBody>
      </DialogContent>
    </Dialog>
  )
}

function AudioProperties({ info }: { info: TrackFileInfo }) {
  const { durationMs, codec, bitDepth, sampleRateHz, bitrateKbps, channels, channelLayout, audioStreamCount, chapterCount } =
    info
  const resolution = [
    bitDepth === null ? null : `${bitDepth} bit`,
    sampleRateHz === null ? null : `${(sampleRateHz / 1_000).toLocaleString()} kHz`,
  ]
    .filter(Boolean)
    .join(' / ')

  return (
    <InfoCard title="Audio">
      <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,8rem),1fr))] gap-2">
        <Metric label="Duration" description="The total playback time." icon={ClockIcon} value={formatClock(durationMs)} />
        {codec !== null && <Metric label="Codec" description="The method used to encode the audio." value={codec} />}
        {resolution !== '' && (
          <Metric
            label="Audio quality"
            description="Bits per audio sample and the number of samples per second."
            value={resolution}
          />
        )}
      </dl>
      <Details
        fields={[
          {
            label: 'Bitrate',
            description: 'The amount of audio data per second.',
            value: bitrateKbps === null ? null : `${bitrateKbps.toLocaleString()} kbps`,
          },
          { label: 'Channels', description: 'The number of audio channels in a stream.', value: channels },
          {
            label: 'Channel layout',
            description: 'How channels are assigned to speaker positions.',
            value: channelLayout,
          },
          {
            label: 'Audio streams',
            description: 'The number of separate audio streams stored in the file.',
            value: audioStreamCount,
          },
          {
            label: 'Chapters',
            description: 'The number of timestamped sections stored in the file.',
            value: chapterCount ?? null,
          },
        ]}
      />
    </InfoCard>
  )
}

function FileProperties({ info, path }: { info: TrackFileInfo | undefined; path: Track['path'] }) {
  const extension = info?.extension?.toLowerCase()

  return (
    <InfoCard title="File">
      {info !== undefined && (
        <dl className="flex flex-wrap items-start gap-2">
          <Metric
            label="File size"
            description="The size of the complete file, including audio and metadata."
            icon={HardDriveIcon}
            value={formatBytes(Number(info.sizeBytes))}
          />
          {extension !== undefined && (
            <Metric label="Extension" description="The suffix at the end of the filename." value={`.${extension}`} hideLabel />
          )}
        </dl>
      )}
      <Hint label="Click to show this file’s location in Explorer.">
        <Button
          type="button"
          variant="ghost"
          className="h-auto w-full justify-start rounded-md bg-surface-hover/45 px-3 py-2.5 text-left text-xs font-normal whitespace-normal hover:bg-surface-hover"
          aria-label={`Show in Explorer: ${path}`}
          onClick={() => void revealItemInDir(path).catch(reportError)}
        >
          <FolderOpenIcon aria-hidden="true" />
          <span className="min-w-0 [overflow-wrap:anywhere]">{path}</span>
        </Button>
      </Hint>
      {info !== undefined && (
        <Details
          fields={[
            { label: 'Container', description: 'The file format that holds the audio and metadata.', value: info.container },
          ]}
        />
      )}
    </InfoCard>
  )
}

function EncodingProperties({ info: { codecProfile, compression, bitrateMode, encoder } }: { info: TrackFileInfo }) {
  const fields = [
    { label: 'Codec profile', description: 'The set of features used within the codec.', value: codecProfile },
    {
      label: 'Compression',
      description: 'Whether the audio is uncompressed or compressed with or without loss.',
      value: compression === null ? null : compressionLabels[compression],
    },
    {
      label: 'Bitrate mode',
      description: 'Whether the bitrate stays constant or changes during playback.',
      value: bitrateMode === null ? null : bitrateModeLabels[bitrateMode],
    },
    { label: 'Encoder', description: 'The software that encoded the audio.', value: encoder },
  ]
  if (fields.every(({ value }) => value === null)) return null

  return (
    <InfoCard title="Encoding">
      <Details fields={fields} />
    </InfoCard>
  )
}

function InfoCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3 rounded-lg border bg-surface p-3">
      <h3 className="text-sm font-semibold">{title}</h3>
      {children}
    </section>
  )
}

function Metric({
  label,
  description,
  value,
  icon: Icon,
  hideLabel = false,
}: {
  label: string
  description: string
  value: string
  icon?: LucideIcon
  hideLabel?: boolean
}) {
  return (
    <Hint label={description}>
      <div className="flex min-w-0 flex-col justify-center rounded-md bg-surface-hover px-3 py-2.5">
        <dt className={hideLabel || Icon !== undefined ? 'sr-only' : 'text-xs text-muted-foreground'}>{label}</dt>
        <dd className="flex items-center gap-2.5 font-semibold tabular-nums">
          {Icon !== undefined && <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />}
          <span className="min-w-0 [overflow-wrap:anywhere]">{value}</span>
        </dd>
      </div>
    </Hint>
  )
}

function Details({ fields }: { fields: readonly { label: string; description: string; value: string | number | null }[] }) {
  const visible = fields.filter(({ value }) => value !== null)
  if (visible.length === 0) return null

  return (
    <dl className="divide-y divide-border text-sm">
      {visible.map(({ label, description, value }) => (
        <Hint key={label} label={description}>
          <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-3 px-1 py-2 last:pb-0">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="text-right tabular-nums [overflow-wrap:anywhere]">{value}</dd>
          </div>
        </Hint>
      ))}
    </dl>
  )
}

