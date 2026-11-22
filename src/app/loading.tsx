export default function Loading() {
  return (
    <div
      aria-busy="true"
      className="flex-1 flex items-center justify-center px-4 py-24"
    >
      <div className="flex items-center gap-2.5 font-display text-xs text-slate">
        <span className="inline-block w-2 h-2 bg-signal animate-pulse" />
        <span>Loading workspace…</span>
      </div>
    </div>
  );
}
