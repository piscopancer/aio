import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { format } from 'prettier'
import { compile } from 'tailwindcss'
import { createServer, isRunnableDevEnvironment, transformWithOxc } from 'vite'
import config from '../src-tauri/tauri.conf.json' with { type: 'json' }

const site = new URL('../site/', import.meta.url)
const dist = new URL('dist/', site)
const logo = new URL('../app-icon.svg', import.meta.url)
const logoName = basename(fileURLToPath(logo))
const themeSource = new URL('../src/theme.css', import.meta.url)
const themeName = basename(fileURLToPath(themeSource))
const fontStyles = new URL(import.meta.resolve('@fontsource-variable/geist'))
const fontLicense = new URL(import.meta.resolve('@fontsource-variable/geist/LICENSE'))
const fontSource = new URL('files/', fontStyles)
const fontDest = new URL('files/', dist)
const launchSource = new URL('launch.ts', site)
const launchName = 'launch.js'
const [updateEndpoint] = config.plugins.updater.endpoints
if (updateEndpoint === undefined) throw new Error('Missing Aio updater endpoint')

const releaseUrl = new URL('../', updateEndpoint).href.replace(/\/$/, '')
const vite = await createServer({
  root: fileURLToPath(site),
  configFile: false,
  appType: 'custom',
  logLevel: 'warn',
  optimizeDeps: { noDiscovery: true },
  oxc: { jsx: { runtime: 'automatic' } },
  server: { middlewareMode: true, watch: null, ws: false },
})

try {
  const ssr = vite.environments['ssr']
  if (ssr === undefined || !isRunnableDevEnvironment(ssr)) throw new Error('Vite SSR module runner is unavailable')

  const [themeSourceCss, fontCss, fontFiles] = await Promise.all([
    readFile(themeSource, 'utf8'),
    readFile(fontStyles, 'utf8'),
    readdir(fontSource),
  ])
  const theme = await compile(`${fontCss}\n${themeSourceCss}`)
  const themeCss = theme.build([])
  const themeVersion = createHash('sha256').update(themeCss).digest('hex').slice(0, 12)
  const { renderListenPage } = await ssr.runner.import<typeof import('../site/listen')>('/listen.tsx')
  const markup = renderListenPage({
    appName: config.productName,
    logo: logoName,
    releaseUrl,
    theme: `${themeName}?v=${themeVersion}`,
    launch: launchName,
  })
  const launch = await transformWithOxc(await readFile(launchSource, 'utf8'), fileURLToPath(launchSource))
  const html = await format(`<!doctype html>\n${markup}`, {
    parser: 'html',
    htmlWhitespaceSensitivity: 'ignore',
    semi: false,
    singleQuote: true,
  })
  await mkdir(fontDest, { recursive: true })
  await Promise.all(
    fontFiles
      .filter((name) => name.endsWith('-normal.woff2'))
      .map((name) => copyFile(new URL(name, fontSource), new URL(name, fontDest))),
  )
  await copyFile(fontLicense, new URL('OFL-Geist.txt', dist))
  await copyFile(logo, new URL(logoName, dist))
  await writeFile(new URL(themeName, dist), themeCss)
  await writeFile(new URL(launchName, dist), launch.code)
  await writeFile(new URL('index.html', dist), html)
} finally {
  await vite.close()
}
