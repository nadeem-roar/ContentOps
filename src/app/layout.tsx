import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Kurama',
  description: 'Creator Flow marketing: planned, prepared and approved in one place.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
