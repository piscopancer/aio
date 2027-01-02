# TODO

## Замечания по плееру

### Загрузка и поиск треков

- [x] Пока скачиваются обязательные инструменты, явно показать в окне загрузки треков сообщение «Подождите, пока скачаются необходимые инструменты» и указать, какой инструмент скачивается сейчас.
- [x] В окне загрузки треков показывать общий прогресс скачивания всех обязательных инструментов и библиотек.
- [x] Скрывать кнопку Paste, когда ссылка уже вставлена в поле загрузки.
- [x] Добавить кнопку «Скачать больше песен» во всплывающее окно «Скаченные».
- [x] Добавить загрузку плейлистов по ссылкам Spotify и YouTube. Для публичной ссылки Spotify доступны первые 100 треков.
- [x] В поиске по медиатеке автоматически искать песни и в интернете, показывая онлайн-результаты под локальными.
- [x] Уточнить подпись действия Download для трека в плейлисте, чтобы было понятно, что скачивается одна песня. Софа приняла эту кнопку за загрузку всего плейлиста.
- [x] Сохранять состояние загрузок при закрытии диалога, чтобы после повторного открытия видеть текущий прогресс.
- [x] После нажатия «Скачать» в подробном просмотре найденной песни возвращаться к результатам текущего запроса в том же диалоге.
- [ ] Добавлять песни, запущенные в окне «Скачать больше», в очередь, чтобы они продолжали играть после закрытия окна. По кнопке отслеживания песни повторно открывать окно в сохранённом состоянии.
- [ ] В окне «Скачать больше» добавить кнопку воспроизведения выбранного плейлиста. Добавлять в очередь весь плейлист, чтобы его можно было прослушать без скачивания.
- [x] В списке песен окна «Скачать больше» показывать альбом песни в столбце слева от длительности.
- [ ] Проверить загрузку плейлистов Spotify. Получать список песен по ссылке на плейлист и подбирать соответствующие записи на YouTube для скачивания.
- [x] Если в буфере обмена есть ссылка, показывать в глобальном поиске такую же кнопку вставки, как в окне «Скачать больше». По Ctrl+V сразу открывать это окно со ссылкой, даже если глобальный поиск не в фокусе.
- [x] Исправить рассинхронизацию воспроизведения. Иногда предпрослушивание в Download More звучит одновременно с локальной песней в основном плеере.
- [x] Показать подсказку Ctrl+F в поле поиска Download More. Пока диалог открыт, сочетание должно переводить фокус в это поле.

### Плейлисты и медиатека

- [x] После создания плейлиста показать кнопку «Добавить песни». Такого действия ожидал Джарик.
- [x] Добавить кнопку удаления песни прямо в списке треков.
- [x] Разрешить ставить анимированные GIF на обложки плейлистов.
- [x] На главной скрывать целиком категории без песен, включая заголовок и текст пустого состояния.
- [ ] В самом верху главной страницы показывать карточки с незавершёнными делами, чтобы помочь пользователю заметить и попробовать функции приложения. Предусмотреть разные триггеры для показа карточек. Первый пример — песни с неполными тегами или без обложки. В карточке показывать конкретную песню и предлагать заполнить недостающие данные или добавить обложку. Дать пользователю возможность пролистывать предложенные песни и полностью скрыть это напоминание.
- [ ] Позволить открывать локальные аудиофайлы через Aio из файлового менеджера.
- [x] Оставлять артиста без аватарки, пока пользователь сам её не задаст. Разрешить выбрать изображение из обложек альбомов его песен или загрузить собственное изображение, включая анимированный GIF.
- [x] Разрешить выбирать несколько песен для массового удаления или копирования в буфер обмена.
- [ ] Добавить в контекстное меню песни конвертацию аудиофайла с выбором формата, в том числе MP3 и M4A, для совместимости с другими плеерами.
- [x] На странице альбома разрешить менять его название и обложку.
- [ ] На странице жанра показывать все песни медиатеки с галочками. Отмеченные песни относятся к этому жанру, а новые можно добавить, поставив галочки рядом с ними.
- [ ] На странице автора разрешить менять сведения о нём и его имя. Если автор с таким именем уже существует, показывать диалог слияния с двумя карточками авторов и иконкой слияния между ними.

### Интерфейс, управление и текст песни

- [x] Добавить крестик для закрытия экрана с найденными онлайн-тегами.
- [x] Если текст песни не найден из-за неточных тегов, повторить поиск текста после обновления тегов.
- [x] Добавить клавиши для увеличения и уменьшения громкости.
- [x] В полноэкранном режиме текста песни показать регулятор громкости и кнопку отключения звука.
- [x] Добавить кнопку «Скачать» справа от панели вкладок и сделать ряд вкладок прокручиваемым по горизонтали.
- [x] Убрать некликабельные промежутки между строками текста песни, чтобы вся область строк реагировала на клик.
- [x] В подборках на главной сделать горизонтальную прокрутку при нажатом колесе мыши плавной, как в браузере. Сейчас прокрутка идёт шагами, как при использовании стрелок справа от заголовка.
- [x] Включить модальные окна с вкладками в историю навигации. Переход назад должен закрывать окно «Скачать больше», а переход вперёд — открывать его с тем же поиском.
- [x] Исправить смену обложки альбома в редакторе тегов. При выборе существующего альбома оставлять сведения об альбоме и его обложку доступными для редактирования.
- [x] Перенести кнопку «Найти онлайн» в нижнюю панель редактора тегов и убрать кнопку Cancel.
- [x] Учитывать композиторов и авторов текста при поиске тегов.
- [x] Проверить, есть ли у [LyricFind](https://lyrics.lyricfind.com/) API для получения текстов песен. [Клиент API](https://github.com/ihassin/lyricfind) использует ключи. Открытой выдачи ключей не найдено, условия доступа можно уточнить [у LyricFind](https://www.lyricfind.com/contact).

## A new app icon

The current icon in `app-icon.svg` is too plain and gets lost among other icons in the taskbar and the Start menu. The app needs a more memorable icon that stays in the peach palette of the interface, so that the icon and the accent colour read as one brand. Once the new SVG is ready, the platform icons in `src-tauri/icons` have to be regenerated from it with `tauri icon`.

## Finding songs to download by name

Getting a new song into the library is still done by hand: open some MP3 site, wait for its slow search, play a few seconds of each result to find the right recording, download the file and then move it into the library folder. A single song easily takes five to ten minutes this way. Since the app is meant for personal use only, it should take over this routine and search those sources by itself, the way a person would.

The download dialog behind the Download button would grow into a larger search view. A typed artist and title are sent to several sources at once, such as the popular Russian MP3 sites, VK Music and any catalogue that indexes MP3 files from many sites, and the results arrive in one list as each source answers. Every result shows the source it was found on, its length and bitrate where known, and a button that streams a short preview right in the app, so the right version can be picked without leaving it. One more click downloads the file straight into the library.

Before the work starts, the sources have to be looked over one by one: which of them give a usable search page or API, which need scraping, how VK Music can be reached, and how quickly each one answers. A first version with two or three dependable sources would already save most of the time, and further sources can be added one at a time later.

## Named marks inside a song

Long tracks such as hour-long DJ mixes or albums uploaded as one file are hard to move around in: the only way to reach a favourite part is to drag the progress bar and listen until the right moment comes. I want to be able to set my own marks at chosen moments of a song, each with a name, for example "drop", "second track" or "chorus".

The marks would show on the progress bar of the player as small ticks, with the name in a tooltip on hover, and clicking one would jump there. Keyboard shortcuts would jump to the previous and the next mark from the current position, so a mix can be skipped through part by part without touching the mouse. Adding a mark should be possible while the song plays, at the current moment, with the name typed right away, and marks should be renameable, movable and removable afterwards. The marks belong to the song, so they would be kept in the database by track and survive restarts and rescans. A first version with adding, showing and jumping would take two or three days.

Call these named marks episodes. In the bottom player, place the Episodes button at the far right of the play/pause row, directly above the right edge of the progress bar. Clicking it opens a popover listing the current song's episodes. The popover also opens a larger dialog for entering and editing each episode's timecode and name.

When a song has episodes, holding a modifier key while dragging the progress bar snaps the seek position to an episode timecode and shows the selected episode's name in a tooltip. Releasing the mouse hides the tooltip and starts playback exactly at the selected timecode. The modifier key (Ctrl, Shift or Alt) and the shortcuts for the previous and next episode are still to be chosen.

## Bug: a playlist will not play after its folder is shown again

When the folder that holds the playing song is hidden with the eye button in the Folders settings, the song leaves the queue as it should. If the folder is then shown again and a playlist whose songs lie in that folder is played, for example from the play button on the playlist in the sidebar, nothing starts and a toast says "There is nothing to play", although the folder is visible again and its songs should be playable at once.

The likely cause is something that is not refreshed when a folder is shown again: either the frontend keeps the playlist's cached tracks with the playability they had while the folder was hidden, or the backend still treats those tracks as unplayable when it builds the queue from the playlist. The fix should start by reproducing the case and checking which of the two holds stale data. Showing a folder should then invalidate everything that hiding it changed, the same way as hiding does. This is likely a matter of an hour or two.
