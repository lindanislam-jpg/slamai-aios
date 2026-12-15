import { FileText, Folder } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

export interface PackFolderCard {
  key: string;
  title: string;
  subtitle?: string;
  lines: ReactNode[];
  href: string;
  kind?: "folder" | "file";
}

/** Album-style grid of folders (projects, discipline/stage groups or packs). */
export function PackFolderGrid({ items }: { items: PackFolderCard[] }) {
  return (
    <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
      {items.map((f) => {
        const Icon = f.kind === "file" ? FileText : Folder;
        const external = /^https?:/.test(f.href);
        const body = (
          <div className="flex gap-3 p-3.5">
            <Icon className="mt-0.5 h-8 w-8 shrink-0 text-gold-300" aria-hidden />
            <div className="min-w-0 space-y-0.5">
              <div className="truncate text-sm font-semibold text-ink-100" title={f.title}>{f.title}</div>
              {f.subtitle && <div className="truncate text-[11px] text-ink-300" title={f.subtitle}>{f.subtitle}</div>}
              {f.lines.map((l, i) => <div key={i} className="text-xs text-ink-200">{l}</div>)}
            </div>
          </div>
        );
        return (
          <li key={f.key} className="card overflow-hidden transition hover:border-gold-500/60">
            {external ? (
              <a href={f.href} target="_blank" rel="noreferrer" className="block focus:outline-none focus-visible:ring-2 focus-visible:ring-gold-400">{body}</a>
            ) : (
              <Link href={f.href} className="block focus:outline-none focus-visible:ring-2 focus-visible:ring-gold-400">{body}</Link>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function Crumbs({ items, right }: { items: { label: string; href?: string }[]; right?: ReactNode }) {
  return (
    <nav className="mb-3 flex flex-wrap items-center gap-1 text-sm" aria-label="Folders">
      {items.map((c, i) => (
        <span key={i} className="flex items-center gap-1">
          {i > 0 && <span className="text-ink-400" aria-hidden>›</span>}
          {c.href ? <Link className="link" href={c.href}>{c.label}</Link> : <span className="font-semibold text-ink-100">{c.label}</span>}
        </span>
      ))}
      {right && <span className="ml-auto text-xs">{right}</span>}
    </nav>
  );
}
