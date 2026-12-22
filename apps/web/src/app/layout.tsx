import type { Metadata } from 'next';
import type { ReactNode } from 'react';

import './styles.css';

export const metadata: Metadata = {
  title: { default: 'Berkasly — Pengolah berkas pribadi', template: '%s | Berkasly' },
  description: 'Konversi, kompres, dan kelola berkas secara privat.'
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="id">
      <body>{children}</body>
    </html>
  );
}
