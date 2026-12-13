import { DownloadIcon, ExternalLinkIcon } from 'lucide-react'
import type { CSSProperties } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

type ListenPageProps = {
  appName: string
  logo: string
  releaseUrl: string
  theme: string
  launch: string
}

const styles = {
  page: {
    colorScheme: 'dark',
    fontFamily: 'var(--app-font-sans)',
    background: 'var(--surface)',
    color: 'var(--foreground)',
  },
  body: {
    display: 'grid',
    minHeight: '100dvh',
    margin: 0,
    placeItems: 'center',
  },
  main: {
    display: 'grid',
    justifyItems: 'center',
    gap: '1rem',
    padding: '1.5rem',
    boxSizing: 'border-box',
    width: 'min(100%, 24rem)',
    textAlign: 'center',
    overflowWrap: 'anywhere',
  },
  title: { margin: 0, fontSize: '1.25rem' },
  artists: { margin: '0.25rem 0 0' },
  actions: { display: 'grid', gap: '0.5rem' },
  action: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '0.5rem',
    boxSizing: 'border-box',
    minHeight: '2.5rem',
    padding: '0 1.5rem',
    borderRadius: '9999px',
    fontSize: '0.875rem',
    fontWeight: 700,
    textDecoration: 'none',
  },
  openLink: { background: 'var(--primary)', color: 'var(--primary-foreground)' },
  downloadLink: { background: 'var(--button-secondary-background)', color: 'var(--foreground)' },
} satisfies Record<string, CSSProperties>

function ListenPage({ appName, logo, releaseUrl, theme, launch }: ListenPageProps) {
  const listenLabel = `Listen in ${appName}`
  return (
    <html lang="en" style={styles.page}>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <link rel="stylesheet" href={theme} />
        <title>{listenLabel}</title>
      </head>
      <body style={styles.body}>
        <main style={styles.main}>
          <img src={logo} alt={appName} width={80} height={80} />
          <div data-song-info hidden>
            <h1 data-song-title style={styles.title} />
            <p data-song-artists style={styles.artists} />
          </div>
          <div style={styles.actions}>
            <div data-open-action hidden>
              <a data-open-link style={{ ...styles.action, ...styles.openLink }}>
                <ExternalLinkIcon size={16} aria-hidden />
                {listenLabel}
              </a>
            </div>
            <a href={releaseUrl} style={{ ...styles.action, ...styles.downloadLink }}>
              <DownloadIcon size={16} aria-hidden />
              {`Download ${appName}`}
            </a>
          </div>
        </main>
        <script type="module" src={launch} />
      </body>
    </html>
  )
}

export function renderListenPage(props: ListenPageProps) {
  return renderToStaticMarkup(<ListenPage {...props} />)
}
