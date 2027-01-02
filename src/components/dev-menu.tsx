import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTrigger } from '@/components/ui/dialog'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Toaster } from '@/components/ui/sonner'
import { chapterTimePattern } from '@/lib/chapters'
import { isActiveDownload } from '@/lib/downloads'
import { CommandError } from '@/lib/ipc'
import { queries, queryClient } from '@/lib/query'
import { chapterEndMessage, createToasts, errorContext, toasts } from '@/lib/toasts'

async function gallerySamples() {
  const [tracks, playlists, downloads] = await Promise.all([
    queryClient.ensureQueryData(queries.tracks()).catch(() => []),
    queryClient.ensureQueryData(queries.playlists()).catch(() => []),
    queryClient.ensureQueryData(queries.downloads()).catch(() => []),
  ])
  const song = tracks.find(track => track.cover) ?? tracks[0] ?? { id: null, title: 'Human Happens / Paint Me A Picture', cover: null }
  const playlist = playlists.find(list => list.trackCount && list.cover)
    ?? playlists.find(list => list.trackCount)
    ?? playlists[0]
    ?? { id: null, name: 'Late Night Drive' }
  const firstTrackId = playlist.id === null ? undefined
    : (await queryClient.ensureQueryData(queries.playlist(playlist.id)).catch(() => undefined))?.tracks[0]?.id
  const download = downloads.find(item => isActiveDownload(item.stage))
    ?? downloads.find(item => item.stage.kind === 'done' && item.cover)
    ?? downloads.find(item => item.stage.kind === 'done')
    ?? downloads[0]
    ?? {
      id: null,
      title: song.title,
      cover: song.cover ? { kind: 'file' as const, path: song.cover } : null,
    }
  return { song, playlist, firstTrackId, download }
}

const clipboard = 'The clipboard is busy.'
const gallery = 'dev-toast-gallery'

function timeMessage(value: string) {
  const input = document.createElement('input')
  input.required = true
  input.pattern = chapterTimePattern
  input.value = value
  return input.validationMessage
}

type Example = [
  description: string,
  show: (notifications: ReturnType<typeof createToasts>, samples: Awaited<ReturnType<typeof gallerySamples>>) => void,
]

const groups = {
  Загрузки: [
    ['Запущена загрузка одной песни. Название помогает сверить выбор.', (t, { download }) => t.downloading(download, download.id)],
    ['Из плейлиста в очередь загрузок попала одна песня.', t => t.queued(1)],
    ['Плейлист отправлен на загрузку. Число показывает, сколько песен встало в очередь.', t => t.queued(12)],
    ['Песня загружена. Для каждой завершённой загрузки появляется отдельное уведомление.', (t, { song }) => t.downloaded(song)],
    ['Загрузка завершилась ошибкой. Кнопка справа открывает причину и технические детали.', (t, { download }) =>
      t.downloadFailed(download, new CommandError({ type: 'fetch', reason: 'Connection timed out' }))],
    ['В Download more не удалось получить результаты поиска.', t =>
      t.failure(new CommandError({ type: 'fetch', reason: 'Search service unavailable' }))],
    ['Не удалось получить аудио выбранного результата для прослушивания.', t =>
      t.failure(new CommandError({ type: 'fetch', reason: 'Audio stream unavailable' }))],
  ],
  'Импорт в папку': [
    ['В папку скопирована одна песня.', t => t.imported(1, 0, 0)],
    ['Все выбранные песни скопированы и добавлены в библиотеку.', t => t.imported(3, 0, 0)],
    ['Часть песен импортирована, от копирования дубликатов отказались.', t => t.imported(2, 1, 0)],
    ['Все выбранные песни пропущены при подтверждении дубликатов.', t => t.imported(0, 2, 0)],
    ['Ни один файл не удалось прочитать, скопировать или добавить в библиотеку.', t => t.imported(0, 0, 2)],
    ['Часть файлов импортирована, при обработке остальных возникли ошибки.', t => t.imported(2, 0, 1)],
    ['Дубликат пропущен, остальные файлы не удалось импортировать.', t => t.imported(0, 1, 2)],
    ['В одной партии есть успешные импорты, пропущенные дубликаты и ошибки.', t => t.imported(3, 2, 1)],
  ],
  'Очередь и воспроизведение': [
    ['В очередь воспроизведения добавлена одна песня.', t => t.enqueued(1)],
    ['В очередь воспроизведения добавлено несколько песен.', t => t.enqueued(8)],
    ['Команда плеера отклонена, например если очередь пуста.', t =>
      t.failure(new CommandError({ type: 'playback', reason: { type: 'nothingToPlay' } }))],
    ['Плеер сообщил о сбое во время воспроизведения.', t =>
      t.failure(new CommandError({ type: 'audio', reason: 'Output device disconnected' }))],
    ['Не получилось запустить или продолжить предпрослушивание.', t => t.failure(new Error('Preview could not start'))],
    ['Не удалось поставить онлайн-песню в очередь.', t => t.failure(new Error('Online queue unavailable'))],
    ['Не удалось открыть песню по ссылке из Discord.', t => t.failure(new Error('Could not open song link'))],
  ],
  Плейлисты: [
    ['Все выбранные песни добавлены в плейлист.', (t, { playlist, firstTrackId }) =>
      t.playlist(playlist, { added: 3, skipped: 0 }, firstTrackId)],
    ['Все выбранные песни уже есть в плейлисте. Состав не изменился.', (t, { playlist }) => t.playlist(playlist, { added: 0, skipped: 2 })],
    ['Добавлена одна новая песня, остальные уже были в плейлисте.', (t, { playlist }) => t.playlist(playlist, { added: 1, skipped: 2 })],
    ['Добавлено несколько песен. Отдельно указано число пропущенных совпадений.', (t, { playlist }) =>
      t.playlist(playlist, { added: 4, skipped: 1 })],
  ],
  'Теги и главы': [
    ['Редактор сохранил изменения в тегах песни.', (t, { song }) => t.saved(song)],
    ['Запасная подпись при сохранении без названия, если редактор передал пустую строку.', t => t.saved({ id: null, title: '' })],
    ['При сохранении глав поле времени осталось пустым. Текст зависит от языка WebView.', t =>
      t.invalidChapter(timeMessage(''))],
    ['Время начала главы не соответствует формату. Текст формирует WebView.', t =>
      t.invalidChapter(timeMessage('1:75'))],
    ['Глава начинается в момент окончания песни или позже.', t => t.invalidChapter(chapterEndMessage)],
    ['Не удалось прочитать главы при открытии редактора.', t =>
      t.failure(new CommandError({ type: 'songFile', reason: 'Cannot read chapters' }, { command: 'trackChapters', args: [42] }))],
  ],
  'Буфер обмена': [
    ['Не удалось скопировать текст песни из панели или окна поиска текста.', t =>
      t.failure(new Error(clipboard), errorContext.lyrics)],
    ['Команда Share не смогла скопировать один файл.', t =>
      t.failure(new CommandError({ type: 'clipboard', reason: clipboard }), errorContext.files(1))],
    ['Команда Share не смогла скопировать несколько файлов.', t =>
      t.failure(new CommandError({ type: 'clipboard', reason: clipboard }), errorContext.files(3))],
    ['Не удалось скопировать название и исполнителя одной песни.', t =>
      t.failure(new Error(clipboard), errorContext.titles(1))],
    ['Не удалось скопировать названия и исполнителей нескольких песен.', t =>
      t.failure(new Error(clipboard), errorContext.titles(3))],
  ],
  'Библиотека и система': [
    ['Ошибка чтения данных без встроенного сообщения на экране. Клик показывает вызов и аргументы.', t =>
      t.failure(new CommandError({ type: 'storage', reason: 'Database is locked' }, { command: 'getFolder', args: [7] }))],
    ['Библиотека отклонила изменение. Здесь добавляемая папка пересекается с существующей.', t =>
      t.failure(new CommandError({ type: 'library', reason: { type: 'overlaps', existing: 'D:\\Music' } },
        { command: 'addFolder', args: ['D:\\Music\\Live'] }))],
    ['Не удалось начать перетаскивание файлов из библиотеки.', t =>
      t.failure(new CommandError({ type: 'fileDrag', reason: 'Could not start file drag' }))],
    ['Проводник не смог показать файл или папку.', t => t.failure('The system cannot find the path specified.')],
    ['Не удалось открыть внешнюю ссылку из настроек или списка источников.', t =>
      t.failure(new Error('Could not open the link in your browser'))],
  ],
} satisfies Record<string, Example[]>

const examples = Object.entries(groups).flatMap(([group, entries], groupIndex) =>
  entries.map(([description, show], index) => ({ group, groupIndex, first: index === 0, description, show })),
).map((example, index) => ({ ...example, number: index + 1, row: index + example.groupIndex + 2 }))

async function showRandomToast() {
  const example = examples[Math.floor(Math.random() * examples.length)]
  if (example) example.show(toasts, await gallerySamples())
}

function ToastGallery({ onNavigate }: { onNavigate: () => void }) {
  useEffect(() => {
    let disposed = false
    const ids: string[] = []
    void gallerySamples().then(samples => {
      if (disposed) return
      for (const { number, row, show } of examples) {
        const id = `${gallery}-${number}`
        ids.push(id)
        show(createToasts({
          id,
          toasterId: gallery,
          duration: Infinity,
          dismissible: false,
          style: { gridRow: row, gridColumn: 1, position: 'relative', transform: 'none', touchAction: 'pan-y' },
        }, onNavigate), samples)
      }
    })
    return () => {
      disposed = true
      for (const id of ids) toast.dismiss(id)
    }
  }, [onNavigate])

  return (
    <ScrollArea className="min-h-0 flex-1" viewportClassName="px-6 pb-6">
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-6 gap-y-4 [&>section]:contents">
        <Toaster id={gallery} className="contents!" expand visibleToasts={examples.length} hotkey={[]} gap={0} />
        {examples.map(({ group, first, number, row, description }) => (
          <div className="contents" key={number}>
            {first && (
              <h3 className="col-span-full border-b pt-6 pb-2 font-semibold" style={{ gridRow: row - 1 }}>{group}</h3>
            )}
            <div className="col-start-2 flex items-baseline gap-3 text-sm select-text" style={{ gridRow: row }}>
              <span className="font-mono text-primary tabular-nums">{String(number).padStart(2, '0')}</span>
              <p className="text-muted-foreground">{description}</p>
            </div>
          </div>
        ))}
      </div>
    </ScrollArea>
  )
}

export default function DevMenu() {
  const [visible, setVisible] = useState(false)
  const [open, setOpen] = useState(false)
  const closeGallery = useCallback(() => setOpen(false), [])
  useEffect(() => {
    const toggle = (event: KeyboardEvent) => {
      if (event.key !== 'F12' || event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return
      event.preventDefault()
      if (!event.repeat) setVisible(value => !value)
    }
    window.addEventListener('keydown', toggle, true)
    return () => window.removeEventListener('keydown', toggle, true)
  }, [])

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {visible && (
        <div className="fixed right-4 bottom-26 z-50 flex flex-col gap-2 rounded-xl border bg-card/95 p-2 shadow-2xl">
          <DialogTrigger asChild>
            <Button variant="secondary">Toasts</Button>
          </DialogTrigger>
          <Button variant="secondary" onClick={() => void showRandomToast()}>Random toast</Button>
        </div>
      )}
      <DialogContent expandable aria-describedby={undefined} className="h-[calc(100dvh-4rem)] max-w-4xl bg-background">
        <DialogHeader heading="Toasts" />
        <ToastGallery onNavigate={closeGallery} />
      </DialogContent>
    </Dialog>
  )
}
