import type { Album, AlbumId, Artist, Genre, Playlist, SearchLyrics, Track } from '@/bindings'

/** How many matches of each kind the search shows. */
const LIMITS = { songs: 5, artists: 4, albums: 4, playlists: 4, genres: 4 } as const

/** Lower case without accents, so "Bjork" finds "Björk". */
function normalize(text: string) {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
}

/** Words of a text: runs of letters or digits, so "AC/DC" gives "ac" and "dc". */
function wordsOf(text: string) {
  return normalize(text).match(/[\p{L}\p{N}]+/gu) ?? []
}

/** A query split into words; an item matches when every word matches some word of its fields, in any order. */
type Terms = { whole: string; words: string[] }

function terms(query: string): Terms {
  return { whole: normalize(query.trim()), words: wordsOf(query) }
}

export const MAX_NAME_TYPOS = 2

/** Typos a query word of this length may contain: none in short words, where any typo makes another word, then one, then two. */
function typosAllowed(word: string) {
  if (/^\d+$/.test(word) || word.length < 4) return 0
  return word.length < 7 ? 1 : MAX_NAME_TYPOS
}

/** Fewest edits (insert, delete, replace, swap of neighbours) turning a word into the target or its prefix. */
function editDistance(word: string, target: string, prefix: boolean) {
  const rows = [Array.from({ length: target.length + 1 }, (_, j) => j)]
  for (let i = 1; i <= word.length; i++) {
    const row = [i]
    for (let j = 1; j <= target.length; j++) {
      const replace = (rows[i - 1]?.[j - 1] ?? 0) + (word[i - 1] === target[j - 1] ? 0 : 1)
      let cost = Math.min((rows[i - 1]?.[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, replace)
      if (i > 1 && j > 1 && word[i - 1] === target[j - 2] && word[i - 2] === target[j - 1])
        cost = Math.min(cost, (rows[i - 2]?.[j - 2] ?? 0) + 1)
      row.push(cost)
    }
    rows.push(row)
  }
  const last = rows[word.length] ?? []
  return prefix ? Math.min(...last) : (last[target.length] ?? Infinity)
}

export const searchNameKey = (name: Track['title']) => wordsOf(name).join('')

/** Compares complete normalized names with the same typo limits as library search. */
export function similarNameKeys(left: ReturnType<typeof searchNameKey>, right: ReturnType<typeof searchNameKey>) {
  if (left === '' || right === '') return false
  if (left === right) return true
  const allowed = typosAllowed(left.length <= right.length ? left : right)
  return allowed > 0 && Math.abs(left.length - right.length) <= allowed && editDistance(left, right, false) <= allowed
}

/** Cost of matching one query word against one word of an item, lower is better: 0 when the item word starts with it, 1 when it sits inside it, 2 and up per typo; null when it does not match. */
function wordCost(query: string, target: string) {
  if (target.startsWith(query)) return 0
  if (target.includes(query)) return 1
  const allowed = typosAllowed(query)
  if (allowed === 0) return null
  // a typo in the first letter is rare and lets far too much through
  if (query[0] !== target[0] && query[1] !== target[1]) return null
  const typos = editDistance(query, target.slice(0, query.length + allowed), true)
  return typos <= allowed ? 1 + typos : null
}

function bestWordCost(word: string, targets: readonly string[], costOf: typeof wordCost) {
  let best = Infinity
  for (const target of targets) {
    best = Math.min(best, costOf(word, target) ?? Infinity)
    if (best === 0) break
  }
  return best
}

/** Every query word must match somewhere, with a penalty for matches outside the main field. */
function matchWords(words: string[], main: readonly string[], others: string[], costOf = wordCost) {
  let total = 0
  let hasTypos = false
  for (const word of words) {
    const inMain = bestWordCost(word, main, costOf)
    const cost = inMain === 0 ? 0 : Math.min(inMain, bestWordCost(word, others, costOf) + 0.5)
    if (cost === Infinity) return null
    if (cost >= 2) hasTypos = true
    total += cost
  }
  return { score: total, hasTypos }
}

/** Rank of an item, with a head start when its name starts with the whole query. */
function rankedFields({ whole, words }: Terms, name: string, others: (string | number | null)[]) {
  const otherWords = others.flatMap((field) => (field === null ? [] : wordsOf(String(field))))
  const match = matchWords(words, wordsOf(name), otherWords)
  if (match === null) return null
  return { ...match, score: match.score - (normalize(name).startsWith(whole) ? 1 : 0) }
}

function rank(parsed: Terms, name: string, others: (string | number | null)[]) {
  return rankedFields(parsed, name, others)?.score ?? null
}

/** Items that match, best rank first and alphabetical within a rank, cut to `limit`. */
function best<T>(items: T[], limit: number, score: (item: T) => number | null, name: (item: T) => string) {
  return items
    .flatMap((item) => {
      const value = score(item)
      return value === null ? [] : [{ item, value }]
    })
    .sort((a, b) => a.value - b.value || name(a.item).localeCompare(name(b.item)))
    .slice(0, limit)
    .map(({ item }) => item)
}

/** Items whose name matches the query best first, for the suggestions of a field; an empty query matches nothing. */
export function suggest<T>(query: string, items: T[], limit: number, name: (item: T) => string) {
  const parsed = terms(query)
  if (parsed.words.length === 0) return []
  return best(items, limit, (item) => rank(parsed, name(item), []), name)
}

/** Test of whether a name matches the query, for filtering a list in place; an empty query lets everything through. */
export function matcher(query: string) {
  const parsed = terms(query)
  return (name: string, others: (string | number | null)[] = []) =>
    parsed.words.length === 0 || rank(parsed, name, others) !== null
}

function albumSearchFields(album: Album) {
  return [...album.artists.map((artist) => artist.name), album.year]
}

export function albumMatcher(query: string) {
  const matches = matcher(query)
  return (album: Album) => matches(album.title, albumSearchFields(album))
}

function trackSearchFields(track: Track) {
  return [...track.artists.map((artist) => artist.name), track.album]
}

export function trackMatcher(query: string) {
  const matches = matcher(query)
  return (track: Track) => matches(track.title, trackSearchFields(track))
}

/** Promote matches while keeping the original order within both groups. */
export function matchesFirst<const T>(items: readonly T[], matches: (item: T) => boolean) {
  const matched: { item: T; match: boolean }[] = []
  const unmatched: typeof matched = []
  for (const item of items) {
    const match = matches(item)
    const group = match ? matched : unmatched
    group.push({ item, match })
  }
  return unmatched.length === 0 ? matched : matched.concat(unmatched)
}

export type Library = { tracks: Track[]; albums: Album[]; artists: Artist[]; playlists: Playlist[]; genres: Genre[] }

const phraseOf = (words: string[]) => ` ${words.join(' ')} `

/** Tokenize when the lyrics change, leaving only matching and sorting to each search. */
export function indexSearchLyrics(lyrics: readonly SearchLyrics[]) {
  return new Map(
    lyrics.map(({ trackId, text }) => {
      const words = wordsOf(text)
      return [trackId, { words: [...new Set(words)], phrase: phraseOf(words) }] as const
    }),
  )
}

function searchSongs(
  parsed: Terms,
  tracks: Track[],
  yearOf: ReadonlyMap<AlbumId, number | null>,
  lyrics: ReturnType<typeof indexSearchLyrics> | undefined,
) {
  const phrase = phraseOf(parsed.words)
  // The same word appears in many songs. Compare each pair only once per query.
  const costs = new Map<string, number | null>()
  const cachedWordCost: typeof wordCost = (word, target) => {
    const key = `${word} ${target}`
    const cached = costs.get(key)
    if (cached !== undefined) return cached
    const cost = wordCost(word, target)
    costs.set(key, cost)
    return cost
  }
  const matches = tracks.flatMap((track) => {
    const metadata = rankedFields(parsed, track.title, [
      ...trackSearchFields(track),
      track.albumId === null ? null : (yearOf.get(track.albumId) ?? null),
    ])
    const text = lyrics?.get(track.id)
    const exactLyrics = text?.phrase.includes(phrase) === true
    const lyricMatch = text === undefined || exactLyrics ? null : matchWords(parsed.words, text.words, [], cachedWordCost)
    const lyricsMatch = exactLyrics || lyricMatch !== null
    // Keep ordinary matches first, but prefer an exact lyric phrase to metadata that needed a typo correction.
    if (metadata !== null && !metadata.hasTypos) return [{ track, lyricsMatch, priority: 0, score: metadata.score }]
    if (exactLyrics) return [{ track, lyricsMatch, priority: 1, score: 0 }]
    if (metadata !== null) return [{ track, lyricsMatch, priority: 2, score: metadata.score }]
    if (lyricMatch !== null) return [{ track, lyricsMatch, priority: 3, score: lyricMatch.score }]
    return []
  })
  return matches
    .sort((a, b) => a.priority - b.priority || a.score - b.score || a.track.title.localeCompare(b.track.title))
    .slice(0, LIMITS.songs)
    .map(({ track, lyricsMatch }) => ({ track, lyricsMatch }))
}

/** Best matches of each kind; songs also match their album's year, so "1987" finds the songs of that year's albums. */
export function searchLibrary(
  query: string,
  { tracks, albums, artists, playlists, genres }: Library,
  lyrics?: ReturnType<typeof indexSearchLyrics>,
) {
  const parsed = terms(query)
  if (parsed.words.length === 0) return null
  const yearOf = new Map(albums.map((album) => [album.id, album.year]))
  return {
    songs: searchSongs(parsed, tracks, yearOf, lyrics),
    artists: best(
      artists,
      LIMITS.artists,
      (artist) => rank(parsed, artist.name, []),
      (artist) => artist.name,
    ),
    albums: best(
      albums,
      LIMITS.albums,
      (album) => rank(parsed, album.title, albumSearchFields(album)),
      (album) => album.title,
    ),
    playlists: best(
      playlists,
      LIMITS.playlists,
      (playlist) => rank(parsed, playlist.name, []),
      (playlist) => playlist.name,
    ),
    genres: best(
      genres,
      LIMITS.genres,
      (genre) => rank(parsed, genre.name, []),
      (genre) => genre.name,
    ),
  }
}

export type SearchResults = NonNullable<ReturnType<typeof searchLibrary>>
