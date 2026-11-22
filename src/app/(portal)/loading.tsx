/**
 * Lightweight inline skeleton scoped INSIDE (portal)/layout.tsx's <main>.
 * Keeps the persistent Navbar + ambient canvas 100% visible with zero dark flash.
 */
export default function PortalLoading() {
  return (
    <div
      aria-busy="true"
      aria-label="Loading view"
      className="mx-auto max-w-7xl px-4 sm:px-6 xl:px-10 py-8 sm:py-10 animate-pulse"
    >
      {/* Header skeleton */}
      <div className="mb-8 pb-6 border-b border-hairline">
        <div className="h-3 w-32 bg-surface border border-hairline rounded-[2px] mb-3" />
        <div className="h-8 w-60 bg-surface border border-hairline rounded-[2px] mb-2.5" />
        <div className="h-4 w-96 max-w-full bg-surface/70 rounded-[2px]" />
      </div>

      {/* Subtle architectural card placeholders */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            className="h-44 rounded-[2px] border border-hairline bg-surface/65 p-5 flex flex-col justify-between"
          >
            <div className="space-y-3">
              <div className="h-4 w-28 bg-paper/70 rounded-[2px]" />
              <div className="h-5 w-3/4 bg-paper/80 rounded-[2px]" />
              <div className="h-3.5 w-full bg-paper/60 rounded-[2px]" />
            </div>
            <div className="h-1.5 w-full bg-hairline/70 rounded-[2px]" />
          </div>
        ))}
      </div>
    </div>
  );
}
