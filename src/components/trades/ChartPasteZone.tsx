"use client";

import * as React from "react";
import { ClipboardPaste, ImagePlus, Loader2, Trash2 } from "lucide-react";
import type { SnapshotInput } from "@/lib/validations/trade";
import {
  isTauriRuntime,
  resolveSnapshotSrc,
  tauriClient,
} from "@/lib/tauri-client";
import { Select } from "@/components/ui/input";
import { cn } from "@/lib/utils";

interface ChartPasteZoneProps {
  snapshots: SnapshotInput[];
  onChange: (next: SnapshotInput[]) => void;
  listenGlobalPaste?: boolean;
}

const STAGES: SnapshotInput["stage"][] = ["CONTEXT", "ENTRY", "EXIT"];
const TIMEFRAMES = ["1m", "5m", "15m", "1H", "4H", "D"];

export function ChartPasteZone({
  snapshots,
  onChange,
  listenGlobalPaste = true,
}: ChartPasteZoneProps) {
  const [isDragging, setIsDragging] = React.useState(false);
  const [uploadingCount, setUploadingCount] = React.useState(0);
  const [error, setError] = React.useState<string | null>(null);
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const snapshotsRef = React.useRef(snapshots);

  React.useEffect(() => {
    snapshotsRef.current = snapshots;
  }, [snapshots]);

  const uploadFiles = React.useCallback(
    async (files: File[]) => {
      const imageFiles = files.filter((f) => f.type.startsWith("image/"));
      if (imageFiles.length === 0) return;

      setError(null);
      setUploadingCount((c) => c + imageFiles.length);

      try {
        const uploaded: SnapshotInput[] = [];
        for (const file of imageFiles) {
          let filePath: string;
          if (isTauriRuntime()) {
            const saved = await tauriClient.saveTradeSnapshot(file);
            filePath = saved.filePath;
          } else {
            const formData = new FormData();
            formData.append("file", file);

            const res = await fetch("/api/uploads", {
              method: "POST",
              body: formData,
            });
            const data = await res.json();
            if (!res.ok) {
              throw new Error(data.error || "Upload failed");
            }
            filePath = data.filePath;
          }

          uploaded.push({
            filePath,
            stage: snapshotsRef.current.length === 0 && uploaded.length === 0
              ? "ENTRY"
              : "EXIT",
            timeframe: "5m",
          });
        }
        onChange([...snapshotsRef.current, ...uploaded]);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to upload image");
      } finally {
        setUploadingCount((c) => Math.max(0, c - imageFiles.length));
      }
    },
    [onChange]
  );

  React.useEffect(() => {
    if (!listenGlobalPaste) return;

    const handlePaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;

      const files: File[] = [];
      for (const item of Array.from(items)) {
        if (item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) files.push(file);
        }
      }
      if (files.length > 0) {
        e.preventDefault();
        void uploadFiles(files);
      }
    };

    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [listenGlobalPaste, uploadFiles]);

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files?.length) {
      void uploadFiles(Array.from(e.dataTransfer.files));
    }
  };

  const updateSnapshot = (
    index: number,
    patch: Partial<SnapshotInput>
  ) => {
    const next = snapshots.map((snap, i) =>
      i === index ? { ...snap, ...patch } : snap
    );
    onChange(next);
  };

  const removeSnapshot = (index: number) => {
    onChange(snapshots.filter((_, i) => i !== index));
  };

  return (
    <div className="space-y-3">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={handleDrop}
        onClick={() => fileInputRef.current?.click()}
        className={cn(
          "flex cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed px-4 py-5 text-center transition-colors",
          isDragging
            ? "border-sky-400 bg-sky-500/10"
            : "border-[#2a364a] bg-[#090b0f]/70 hover:border-sky-500/60 hover:bg-[#111620]"
        )}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          multiple
          className="hidden"
          onChange={(e) => {
            if (e.target.files?.length) {
              void uploadFiles(Array.from(e.target.files));
              e.target.value = "";
            }
          }}
        />
        {uploadingCount > 0 ? (
          <div className="flex items-center gap-2 text-sm text-sky-400">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>Uploading chart snapshot...</span>
          </div>
        ) : (
          <>
            <div className="mb-1.5 flex items-center gap-2 text-slate-200">
              <ClipboardPaste className="h-4 w-4 text-sky-400" />
              <span className="text-sm font-medium">
                Press <kbd className="rounded bg-[#1a2230] px-1.5 py-0.5 font-mono text-xs text-sky-300">Ctrl+V</kbd> to paste chart, or drop/click
              </span>
            </div>
            <p className="text-xs text-slate-500">
              PNG, JPEG, or WebP up to 10 MB — saved locally to /public/uploads
            </p>
          </>
        )}
      </div>

      {error && (
        <p className="rounded border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs text-rose-400">
          {error}
        </p>
      )}

      {snapshots.length > 0 && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {snapshots.map((snap, idx) => (
            <div
              key={`${snap.filePath}-${idx}`}
              className="overflow-hidden rounded-lg border border-[#1e2633] bg-[#090b0f]"
            >
              <div className="relative aspect-video w-full bg-black">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={resolveSnapshotSrc(snap.filePath)}
                  alt={`Chart snapshot ${idx + 1}`}
                  className="h-full w-full object-contain"
                />
                <button
                  type="button"
                  onClick={() => removeSnapshot(idx)}
                  className="absolute top-2 right-2 rounded-md bg-black/70 p-1.5 text-slate-300 hover:bg-rose-600 hover:text-white cursor-pointer"
                  title="Remove snapshot"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="flex items-center gap-2 border-t border-[#1e2633] p-2">
                <Select
                  value={snap.stage}
                  onChange={(e) =>
                    updateSnapshot(idx, {
                      stage: e.target.value as SnapshotInput["stage"],
                    })
                  }
                  className="h-7 text-xs font-mono"
                >
                  {STAGES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </Select>
                <Select
                  value={snap.timeframe}
                  onChange={(e) =>
                    updateSnapshot(idx, { timeframe: e.target.value })
                  }
                  className="h-7 w-24 text-xs font-mono"
                >
                  {TIMEFRAMES.map((tf) => (
                    <option key={tf} value={tf}>
                      {tf}
                    </option>
                  ))}
                </Select>
              </div>
            </div>
          ))}
        </div>
      )}

      {snapshots.length === 0 && (
        <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
          <ImagePlus className="h-3.5 w-3.5" />
          <span>Tip: Copy any chart from thinkorswim or TradingView and hit Ctrl+V.</span>
        </div>
      )}
    </div>
  );
}
