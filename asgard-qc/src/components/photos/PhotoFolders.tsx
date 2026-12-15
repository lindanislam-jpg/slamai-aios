import { Folder } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui";
import { Thumb } from "./Thumb";

export interface FolderCard {
  key: string;
  title: string;
  subtitle?: string;
  count: number;
  pending: number;
  coverId: string | null;
  href: string;
}

/** Album view: one card per folder (a project, or a report inside a project). */
export function PhotoFolders({ folders }: { folders: FolderCard[] }) {
  return (
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-6">
      {folders.map((f) => (
        <li key={f.key} className="card overflow-hidden">
          <Link href={f.href} className="block focus:outline-none focus-visible:ring-2 focus-visible:ring-gold-400">
            <div className="relative">
              {f.coverId ? (
                <Thumb id={f.coverId} hasThumb alt={f.title} className="aspect-[4/3] w-full" />
              ) : (
                <div className="flex aspect-[4/3] w-full items-center justify-center bg-ink-700 text-ink-300"><Folder className="h-8 w-8" /></div>
              )}
              <span className="absolute bottom-1.5 right-1.5 rounded-md bg-ink-900/85 px-1.5 py-0.5 text-[11px] font-semibold text-ink-100">{f.count} photo{f.count === 1 ? "" : "s"}</span>
            </div>
            <div className="space-y-1 p-2.5">
              <div className="flex items-center gap-1.5">
                <Folder className="h-4 w-4 shrink-0 text-gold-300" />
                <span className="truncate text-sm font-semibold text-ink-100" title={f.title}>{f.title}</span>
              </div>
              {f.subtitle && <div className="truncate text-[11px] text-ink-300" title={f.subtitle}>{f.subtitle}</div>}
              <div>{f.pending ? <Badge tone="warn" label={`${f.pending} pending review`} /> : <Badge tone="ok" label="All reviewed" />}</div>
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}
