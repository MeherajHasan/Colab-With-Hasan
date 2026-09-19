'use client';

import { ThemeProvider as NextThemesProvider } from 'next-themes';
import { ReactNode } from 'react';

export function ThemeProvider({ children }: { children: ReactNode }) {
  return (
    <NextThemesProvider
      attribute="class"
      defaultTheme="system"
      enableSystem
      value={{
        dark: 'dark',
        light: 'light',
      }}
      storageKey="task-app-theme"
    >
      {children}
    </NextThemesProvider>
  );
}
