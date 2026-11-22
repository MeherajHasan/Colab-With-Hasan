import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';

export default function NotFound() {
  return (
    <div className="min-h-[100svh] flex items-center justify-center px-4">
      <div className="w-full max-w-md rounded-[2px] border border-hairline bg-surface p-8 text-center">
        <div className="inline-flex items-center gap-2 mb-3">
          <span aria-hidden="true" className="w-1.5 h-1.5 bg-signal inline-block" />
          <span className="font-display tabular-nums text-xs font-medium text-slate">
            Error 404
          </span>
        </div>
        <h1 className="font-display text-2xl font-semibold text-ink mb-2">
          Page not found
        </h1>
        <p className="font-serif text-sm text-slate mb-6 leading-relaxed">
          The manuscript or workspace page you&apos;re looking for doesn&apos;t exist, or your account doesn&apos;t have access to it.
        </p>
        <Link href="/dashboard" className="btn btn-primary">
          <ArrowLeft size={15} />
          <span>Back to Dashboard</span>
        </Link>
      </div>
    </div>
  );
}
