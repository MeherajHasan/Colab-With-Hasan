import type { Metadata } from 'next';
import { Space_Grotesk, Source_Serif_4 } from 'next/font/google';
import { ThemeProvider } from '@/components/providers/ThemeProvider';
import { AppShell } from '@/components/layout/AppShell';
import './globals.css';

const spaceGrotesk = Space_Grotesk({
  subsets: ['latin'],
  weight: ['500', '600'],
  variable: '--font-space-grotesk',
  display: 'swap',
});

const sourceSerif4 = Source_Serif_4({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  style: ['normal', 'italic'],
  variable: '--font-source-serif-4',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'Collaborator Portal — Meheraj Hasan',
  description:
    'Research collaboration portal for Meheraj Hasan — manage manuscripts, sequential milestones, reviews, and team workflows.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${spaceGrotesk.variable} ${sourceSerif4.variable} h-full`}
    >
      <body className="min-h-full overflow-x-clip bg-paper text-ink antialiased selection:bg-signal-dim selection:text-ink">
        <ThemeProvider>
          <AppShell>{children}</AppShell>
        </ThemeProvider>
      </body>
    </html>
  );
}
