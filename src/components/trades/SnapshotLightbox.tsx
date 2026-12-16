"use client";

import * as React from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import type { ChartSnapshot } from "@/types/trading";
import { resolveSnapshotSrc } from "@/lib/tauri-client";
import { Badge } from "@/components/ui/badge";

interface SnapshotLightboxProps {
  snapshots: ChartSnapshot[];
  initialIndex: number | null;
  onClose: () => void;
}

function SnapshotLightboxInner({
  snapshots,
  initialIndex,
  onClose,
}: {
  snapshots: ChartSnapshot[];
  initialIndex: number;
  onClose: () => void;
}) {
  const [index, setIndex] = React.useState<number>(initialIndex);

  React.useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowRight") {
        setIndex((i) => (i + 1) % snapshots.length);
      }
      if (e.key === "ArrowLeft") {
        setIndex((i) => (i - 1 + snapshots.length) % snapshots.length);
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [snapshots.length, onClose]);

  const current = snapshots[index] ?? snapshots[0];

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-black/90 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="flex items-center justify-between border-b border-white/10 px-5 py-3"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5">
          <Badge variant="accent">{current.stage}</Badge>
          <Badge variant="neutral">{current.timeframe}</Badge>
          <span className="font-mono text-xs text-slate-400">
            {index + 1} / {snapshots.length}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-md p-1.5 text-slate-300 hover:bg-white/10 hover:text-white cursor-pointer"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <div
        className="relative flex flex-1 items-center justify-center p-6"
        onClick={(e) => e.stopPropagation()}
      >
        {snapshots.length > 1 && (
          <button
            type="button"
            onClick={() =>
              setIndex((i) => (i - 1 + snapshots.length) % snapshots.length)
            }
            className="absolute left-4 rounded-full bg-black/60 p-2.5 text-slate-200 hover:bg-black/90 cursor-pointer"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
        )}

        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={resolveSnapshotSrc(current.filePath)}
          alt={`Snapshot ${current.stage}`}
          className="max-h-[82vh] max-w-[92vw] rounded-lg border border-white/10 object-contain shadow-2xl"
        />

        {snapshots.length > 1 && (
          <button
            type="button"
            onClick={() => setIndex((i) => (i + 1) % snapshots.length)}
            className="absolute right-4 rounded-full bg-black/60 p-2.5 text-slate-200 hover:bg-black/90 cursor-pointer"
          >
            <ChevronRight className="h-5 w-5" />
          </button>
        )}
      </div>
    </div>
  );
}

export function SnapshotLightbox({
  snapshots,
  initialIndex,
  onClose,
}: SnapshotLightboxProps) {
  if (initialIndex === null || snapshots.length === 0) return null;

  return (
    <SnapshotLightboxInner
      key={initialIndex}
      snapshots={snapshots}
      initialIndex={initialIndex}
      onClose={onClose}
    />
  );
}
