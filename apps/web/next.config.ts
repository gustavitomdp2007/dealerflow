import type { NextConfig } from 'next';

const workspacePackages = ['@dealerflow/config', '@dealerflow/db', '@dealerflow/core'];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,

  // Los packages del monorepo se consumen desde el TypeScript crudo (no desde
  // dist) para que el typecheck y el dev server vean el mismo codigo.
  transpilePackages: workspacePackages,

  // Dependencias nativas o con dependencias nativas: se dejan como `require`
  // en runtime de Node en vez de meterse en el bundle.
  serverExternalPackages: ['@node-rs/argon2', 'pg', 'pg-boss', 'embedded-postgres'],

  // Los packages usan `import './x.js'` (NodeNext), pero webpack no sabe mapear
  // `.js` a `.ts`. Esta alias hace esa traduccion.
  //
  // Ademas, `@node-rs/argon2` es un binario nativo: nunca debe entrar al bundle
  // del navegador. El hashing de contrasena es 100% server-side.
  webpack(config) {
    config.resolve.extensionAlias = {
      ...config.resolve.extensionAlias,
      '.js': ['.ts', '.tsx', '.js', '.jsx'],
      '.mjs': ['.mts', '.ts', '.mjs'],
    };
    config.externals = [...(config.externals ?? []), ({ request }, cb) => {
      if (request?.endsWith('.node') || request === '@node-rs/argon2') {
        return cb(null, `commonjs2 ${request}`);
      }
      cb();
    }];
    return config;
  },

  // En dev los tenants se sirven por subdominio: *.localhost:3000 resuelve a
  // 127.0.0.1 en Chrome y Firefox. Para verlo en otro navegador, usar
  // /etc/hosts o el modo multi-tenant por path (/t/{slug}).
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(self)' },
        ],
      },
    ];
  },
};

export default nextConfig;