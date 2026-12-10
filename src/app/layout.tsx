import type { Metadata, Viewport } from 'next'
import { Inter } from 'next/font/google'
import './globals.css'
import { Header } from '@/components/header'
import { HeaderShell } from '@/components/header-shell'
import { Footer } from '@/components/footer'
import { YandexMetrica } from '@/components/yandex-metrica'
import { UtmCapture } from '@/components/analytics/utm-capture'
import { PwaRegister } from '@/components/pwa-register'
import { InstallStateProvider } from '@/components/pwa/install-state-provider'
import { PromptHost } from '@/components/pwa/prompt-host'
import { StandaloneExternalLinks } from '@/components/pwa/standalone-external-links'
import { PushClickTracker } from '@/components/pwa/push-click-tracker'
import { Heartbeat } from '@/components/pwa/heartbeat'
import { PwaAppBadge } from '@/components/pwa/pwa-app-badge'
import { SessionKeepAlive } from '@/components/auth/session-keepalive'
import {
  buildMetaPixelBootstrapScript,
  sanitizeMetaPixelId,
} from '@/lib/meta-pixel-bootstrap'
import { SITE_DESCRIPTION, SITE_TITLE, SITE_URL, pageMetadata } from '@/lib/seo'

const inter = Inter({
  subsets: ['latin', 'cyrillic'],
})

export const viewport: Viewport = {
  themeColor: '#D85A30',
  colorScheme: 'light',
  // Статус-бар black-translucent: контент под ним, отступы через env(safe-area-inset-*).
  viewportFit: 'cover',
}

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  ...pageMetadata({ title: SITE_TITLE, description: SITE_DESCRIPTION }),
  applicationName: 'KudaClub',
  appleWebApp: {
    capable: true,
    title: 'KudaClub',
    statusBarStyle: 'black-translucent',
  },
  icons: {
    icon: [
      { url: '/favicon.ico', sizes: '32x32' },
      { url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
    ],
    apple: [{ url: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
  },
  other: {
    'mobile-web-app-capable': 'yes',
  },
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  const metaPixelId = sanitizeMetaPixelId(
    process.env.NEXT_PUBLIC_META_PIXEL_ID ?? '',
  )

  return (
    <html lang="ru">
      <head>
        {/* iOS Safari: явный apple-мета-тег (помимо Metadata API). */}
        <meta name="apple-mobile-web-app-capable" content="yes" />
        {metaPixelId ? (
          <script
            dangerouslySetInnerHTML={{
              __html: buildMetaPixelBootstrapScript(metaPixelId),
            }}
          />
        ) : null}
      </head>
      <body className={inter.className}>
        {metaPixelId ? (
          <noscript>
            <img
              height={1}
              width={1}
              style={{ display: 'none' }}
              src={`https://www.facebook.com/tr?id=${metaPixelId}&ev=PageView&noscript=1`}
              alt=""
            />
          </noscript>
        ) : null}
        <InstallStateProvider>
          <UtmCapture />
          <PwaRegister />
          <PushClickTracker />
          <Heartbeat />
          <SessionKeepAlive />
          <PwaAppBadge />
          <StandaloneExternalLinks />
          <div className="flex min-h-screen flex-col overflow-x-clip bg-[#fafaf9] text-gray-900">
            <HeaderShell>
              <Header />
            </HeaderShell>
            <main className="min-w-0 flex-1">{children}</main>
            <Footer />
          </div>
          <PromptHost />
        </InstallStateProvider>
        <YandexMetrica />
      </body>
    </html>
  )
}
