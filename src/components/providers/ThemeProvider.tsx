'use client';

import { ThemeProvider as NextThemesProvider } from 'next-themes';
import { ReactNode } from 'react';

export function ThemeProvider({ children }: { children: ReactNode }) {
  return (
    <NextThemesProvider
      attribute="class"
      defaultTheme="dark"
      enableSystem={false}
      disableTransitionOnChange
      value={{
        dark: 'dark',
        light: 'light',
      }}
      storageKey="colab-portal-theme"
    >
      {children}
    </NextThemesProvider>
  );
}
