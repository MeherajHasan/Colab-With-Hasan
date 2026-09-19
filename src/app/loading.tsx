export default function Loading() {
  return (
    <div className="min-h-[70vh] flex flex-col items-center justify-center">
      <div className="flex flex-col items-center gap-3">
        <div className="w-8 h-8 rounded-full border-2 border-accent/20 border-t-accent animate-spin" />
        <span className="text-xs text-text-muted font-medium animate-pulse">Loading…</span>
      </div>
    </div>
  );
}
