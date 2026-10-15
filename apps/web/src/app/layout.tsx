import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: {
    default: 'Concesionaria',
    template: '%s',
  },
  description: 'Stock de autos usados y 0 km',
  formatDetection: { telephone: true, address: true },
  openGraph: { locale: 'es_AR', type: 'website' },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es-AR">
      <head>
        {/*
          Precarga de la fuente del body. Sin esto, el texto aparece despues
          del paint y el LCP se va al.webfont.
        */}
        <link rel="preconnect" href="/" />
      </head>
      <body>
        <a className="skip-link" href="#contenido">
          Ir al contenido
        </a>
        {children}
      </body>
    </html>
  );
}