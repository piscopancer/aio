import { CatchBoundary, Outlet, useRouterState } from '@tanstack/react-router'
import { Activity, type ReactNode, Suspense, useLayoutEffect, useState } from 'react'
import { RouteError } from '@/components/route-error'
import { ScrollArea } from '@/components/ui/scroll-area'
import { cn } from '@/lib/utils'
import { ScrollContainerContext, ViewVisibilityContext } from '@/lib/virtual'
import { Route as albumsRoute } from '@/routes/albums/index'
import { Route as artistsRoute } from '@/routes/artists/index'
import { Route as homeRoute } from '@/routes/index'
import { Route as foldersRoute } from '@/routes/settings/folders'
import { Route as songsRoute } from '@/routes/songs'

const tabRoutes = [homeRoute, foldersRoute, artistsRoute, albumsRoute, songsRoute] as const

// Load the code up front because the router only waits for lazy pages rendered inside its outlet.
await Promise.all(tabRoutes.map((route) => route.options.component?.preload?.()))

const tabPages = tabRoutes.map((route) => {
  const Page = route.options.component
  return {
    // the route's id is read at render, since the route tree assigns it only after this module has run
    route,
    page: (
      <CatchBoundary getResetKey={() => route.id} errorComponent={RouteError}>
        <Suspense>{Page && <Page />}</Suspense>
      </CatchBoundary>
    ),
  }
})

/** Prepares each tab in the background, then keeps its effects and scroll viewport mounted after the first visit. */
function LibraryTabView({ visible, children }: { visible: boolean; children: ReactNode }) {
  const [visited, setVisited] = useState(visible)
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null)
  if (visible && !visited) setVisited(true)

  return (
    // Hide the entire layer immediately, even while a child transitions its inherited visibility.
    <div inert={!visible} className={cn('absolute inset-0', !visible && 'invisible opacity-0')}>
      <ScrollArea viewportRef={setViewport} className="h-full">
        <ScrollContainerContext value={viewport}>
          <ViewVisibilityContext value={visible}>
            <Activity mode={visible || visited ? 'visible' : 'hidden'}>{children}</Activity>
          </ViewVisibilityContext>
        </ScrollContainerContext>
      </ScrollArea>
    </div>
  )
}

function DetailView() {
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null)
  const pathname = useRouterState({ select: (state) => (state.resolvedLocation ?? state.location).pathname })
  useLayoutEffect(() => {
    if (viewport !== null && viewport.scrollTop !== 0) viewport.scrollTo({ top: 0 })
  }, [pathname, viewport])

  return (
    <div className="absolute inset-0">
      <ScrollArea viewportRef={setViewport} className="h-full">
        <ScrollContainerContext value={viewport}>
          <Outlet />
        </ScrollContainerContext>
      </ScrollArea>
    </div>
  )
}

export function MainView() {
  const routeId = useRouterState({ select: (state) => state.matches.at(-1)?.routeId })
  const shownTab = tabRoutes.find((route) => route.id === routeId)?.id
  return (
    <>
      {tabPages.map(({ route, page }) => (
        <LibraryTabView key={route.id} visible={route.id === shownTab}>
          {page}
        </LibraryTabView>
      ))}
      {shownTab === undefined && <DetailView />}
    </>
  )
}
