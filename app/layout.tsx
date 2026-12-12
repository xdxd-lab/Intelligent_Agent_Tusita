import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "BotSpace · 機器人聊天室",
  description: "私人 Bot 通訊空間，和 Milo、Luna 測試訊息接力與 Dot 連線。",
  icons: { icon: "/favicon.svg", shortcut: "/favicon.svg" },
};
export const viewport: Viewport = {
  width: 'device-width', initialScale: 1, viewportFit: 'cover', interactiveWidget: 'resizes-content'
};

// The same preference keys are used by the appearance dialog. Apply before paint.
const setup = `try{let r=document.documentElement;for(let k of ['theme','size','density','motion','paper']){let v=localStorage.getItem('botspace-'+k);if(v)r.dataset[k]=v}}catch{}`;
export default function RootLayout({children}: {children: React.ReactNode}) {
  return <html lang="zh-Hant" suppressHydrationWarning>
    <head><meta name="theme-color" content="#ffffff"/><script dangerouslySetInnerHTML={{__html:setup}}/></head>
    <body>{children}</body>
  </html>;
}
