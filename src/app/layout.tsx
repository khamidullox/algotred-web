import type { Metadata, Viewport } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { SideNav } from "./_components/side-nav";
import { isCloud } from "./_lib/cloud";
import "./globals.css";

export const metadata: Metadata = {
  title: "Algotred",
  description: "Сигналы проверенного правила, графики и бэктесты",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = { themeColor: "#0b0f14", colorScheme: "dark" };

export default function RootLayout({ children }: { children: ReactNode }) {
  const cloud = isCloud();
  return (
    <html lang="ru">
      <body>
        <div className="shell">
          <aside className="side">
            <Link href="/signals" className="brand">
              <span className="brand-mark" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M4 16l5-6 4 4 7-9" />
                </svg>
              </span>
              <span className="brand-name">Algotred</span>
            </Link>
            <SideNav cloud={cloud} />
            <p className="side-foot">
              {cloud
                ? "Сайт в интернете показывает то, что прислал компьютер: сигналы, свежие свечи и отчёты. Бэктесты и вся история работают на компьютере."
                : "Сайт сделок не открывает: он считает и показывает."}
            </p>
          </aside>
          <main>{children}</main>
        </div>
      </body>
    </html>
  );
}
