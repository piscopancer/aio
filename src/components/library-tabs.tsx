import { useQuery } from '@tanstack/react-query'
import { Link, useMatchRoute } from '@tanstack/react-router'
import { Disc3Icon, FolderOpenIcon, HouseIcon, MicVocalIcon, Music2Icon } from 'lucide-react'
import type { ReactNode } from 'react'
import type { PlaybackContext } from '@/bindings'
import { ActiveTabPill, CountPill, tabPillClass, tabPillListClass } from '@/components/ui/tab-pills'
import { usePlayer } from '@/lib/player'
import { queries } from '@/lib/query'
import { cn } from '@/lib/utils'

/** A chip of the tab bar; TanStack Router marks the one of the current page with `data-status=active`. A chip is a link,
 * which the webview would let the user drag away as a URL, so dragging is off. It isolates its layers, so the grey
 * background gliding under its label still sits above the group's track. */
export const tabClass = cn(tabPillClass, '[-webkit-user-drag:none] data-[status=active]:text-foreground')

/** The tab of the section the queue was started from takes the accent, like a playlist playing in the sidebar; it wins
 * over the colours of hovering and of the current page. */
const playingTabClass = 'text-primary!'

const collectionTabs = [
  { to: '/artists', kind: 'artist', label: 'Artists', Icon: MicVocalIcon },
  { to: '/albums', kind: 'album', label: 'Albums', Icon: Disc3Icon },
  { to: '/songs', kind: 'songs', label: 'Songs', Icon: Music2Icon },
] as const

/** Tabs of the library above the main view: Home and Folders each on its own, then Artists, Albums and Songs from general to specific. */
export function LibraryTabs() {
  const matchRoute = useMatchRoute()
  const counts = {
    songs: useQuery({ ...queries.tracks(), select: (list) => list.length }).data,
    album: useQuery({ ...queries.albums(), select: (list) => list.length }).data,
    artist: useQuery({ ...queries.artists(), select: (list) => list.length }).data,
    folders: useQuery({ ...queries.folders(), select: (list) => list.length }).data,
  }
  // a folder's own page lives outside the settings route, yet belongs to the Folders tab
  const inFolder = matchRoute({ to: '/folders/$folderId', fuzzy: true }) !== false
  // playlists have no tab, the sidebar marks the one playing
  const playingKind = usePlayer((state) => state.context?.kind)
  const playingFrom = (kind: PlaybackContext['kind']) => playingKind === kind && playingTabClass

  return (
    <nav aria-label="Library" className="flex min-w-0 shrink-0 items-center gap-3 overflow-x-auto px-4 py-3">
      <TabGroup>
        <Link
          to="/"
          className={cn(tabClass, playingFrom('recent'), playingFrom('added'))}
          activeOptions={{ exact: true }}
        >
          {({ isActive }) => <TabLabel active={isActive} icon={<HouseIcon />} label="Home" count={undefined} />}
        </Link>
      </TabGroup>
      <TabGroup>
        <Link to="/settings/folders" className={cn(tabClass, inFolder && 'text-foreground', playingFrom('folder'))}>
          {({ isActive }) => (
            <TabLabel active={isActive || inFolder} icon={<FolderOpenIcon />} label="Folders" count={counts.folders} />
          )}
        </Link>
      </TabGroup>
      <TabGroup>
        {collectionTabs.map(({ to, kind, label, Icon }) => (
          <Link key={to} to={to} className={cn(tabClass, playingFrom(kind))}>
            {({ isActive }) => <TabLabel active={isActive} icon={<Icon />} label={label} count={counts[kind]} />}
          </Link>
        ))}
      </TabGroup>
    </nav>
  )
}

/** What a chip shows; the current one has the grey background, one element under a shared layout id, so it glides from
 * the old tab to the new one, across the groups too. */
function TabLabel({
  active,
  icon,
  label,
  count,
}: {
  active: boolean
  icon: ReactNode
  label: string
  count: number | undefined
}) {
  return (
    <>
      {active && <ActiveTabPill layoutId="library-tab-chip" />}
      {icon}
      {label}
      <CountPill count={count} />
    </>
  )
}

/** Chips that belong together, on one shared track. */
function TabGroup({ children }: { children: ReactNode }) {
  return <div className={tabPillListClass}>{children}</div>
}
