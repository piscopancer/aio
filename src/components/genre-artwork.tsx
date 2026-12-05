import { Cover } from '@/components/cover'

const TWO_COVERS = [
  'translateX(-23%) translateZ(-18px) rotateY(-28deg) rotateZ(-10deg)',
  'translateX(21%) translateZ(8px) rotateY(24deg) rotateZ(9deg)',
]
const THREE_COVERS = [
  'translateX(-36%) translateZ(-20px) rotateY(-34deg) rotateZ(-9deg)',
  'translateX(36%) translateZ(-20px) rotateY(34deg) rotateZ(9deg)',
  'translateZ(14px)',
]

/** A clipped stack of genuine song covers, tilted in perspective. */
export function GenreArtwork({ covers }: { covers: readonly string[] }) {
  const transforms = covers.length === 2 ? TWO_COVERS : THREE_COVERS
  return (
    <div aria-hidden="true" className="aspect-square overflow-hidden rounded-md bg-secondary [perspective:22rem]">
      {covers.length <= 1 ? (
        <Cover kind="track" src={covers[0] ?? null} className="size-full" />
      ) : (
        <div className="grid size-full place-items-center [transform-style:preserve-3d]">
          {covers.map((cover, index) => (
            <div
              key={cover}
              className="col-start-1 row-start-1 w-[65%] rounded-md shadow-2xl shadow-black/80"
              style={{ transform: transforms[index] }}
            >
              <Cover kind="track" src={cover} />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
