import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'DealerFlow',
  description: 'Plataforma para concesionarias de autos',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es-AR">
      <body>{children}</body>
    </html>
  );
}