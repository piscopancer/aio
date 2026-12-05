export type TrackRowStatus = 'idle' | 'playing' | 'paused' | 'elsewhere'

export const trackTitleColor = {
  idle: 'text-foreground',
  playing: 'text-primary',
  paused: 'text-primary',
  elsewhere: 'text-primary-dim',
} as const satisfies Record<TrackRowStatus, string>

export const trackArtistText = 'text-sm text-muted-foreground group-hover:text-foreground'
