"use client";

// The site's menu: a column on a wide screen, a strip on a narrow one. The
// current section is marked. Online only the sections that work without the
// computer's files are listed.
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

const icon = (path: ReactNode): ReactNode => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {path}
  </svg>
);

const SECTIONS: readonly { href: string; label: string; online: boolean; icon: ReactNode }[] = [
  { href: "/signals", label: "Сигналы", online: true, icon: icon(<path d="M3 12h4l3-8 4 16 3-8h4" />) },
  { href: "/chart", label: "График", online: false, icon: icon(<><path d="M7 4v16M7 8h0M17 4v16" /><rect x="5" y="8" width="4" height="7" rx="1" /><rect x="15" y="6" width="4" height="9" rx="1" /></>) },
  { href: "/data", label: "Данные", online: false, icon: icon(<><ellipse cx="12" cy="6" rx="7" ry="3" /><path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6" /></>) },
  { href: "/backtest", label: "Бэктест", online: false, icon: icon(<><circle cx="12" cy="12" r="8" /><path d="M12 8v4l3 2" /></>) },
  { href: "/reports", label: "Отчёты", online: false, icon: icon(<><path d="M7 3h7l4 4v14H7z" /><path d="M14 3v4h4M10 12h5M10 16h5" /></>) },
  { href: "/settings", label: "Настройки", online: false, icon: icon(<><circle cx="12" cy="12" r="3" /><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1" /></>) },
];

export function SideNav({ cloud }: { cloud: boolean }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Разделы сайта">
      {SECTIONS.filter((section) => !cloud || section.online).map((section) => (
        <Link key={section.href} href={section.href} aria-current={pathname === section.href || pathname.startsWith(`${section.href}/`) ? "page" : undefined}>
          {section.icon}
          {section.label}
        </Link>
      ))}
    </nav>
  );
}
