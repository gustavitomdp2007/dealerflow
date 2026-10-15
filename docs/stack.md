# Stack: qué elegimos y por qué

Criterio, en orden de peso:

1. **Costo inicial bajo** (arrancar con < USD 20/mes de infra).
2. **Escalar a cientos de concesionarias sin reescribir**.
3. **Tipado estricto y validación en los bordes** (pedido explícito).
4. **Que no requiera aprender 20 herramientas** (perfil generalista).

## Lenguaje y runtime

| Elección | Alternativas descartadas | Por qué |
|---|---|---|
| **TypeScript estricto** (`strict`, `noUncheckedIndexedAccess`) | JavaScript, Python, Go | Un solo lenguaje de punta a punta (DB ↔ API ↔ front ↔ worker), tipos compartidos, e2e más barato. Python sumaría un runtime y una capa de tipos con FFI. Go es ideal pero más caro de escribir para una persona. |

## Frontend (web pública + panel)

| Elección | Alternativas | Por qué |
|---|---|---|
| **Next.js 15 (App Router, RSC)** | Remix/React Router, Astro, Nx | El SEO es el producto: SSR, metadata por página, sitemap, ISR con tags para cachear por tenant. Todo en un solo proceso. |
| **Tailwind v4 + CSS variables** | CSS Modules, styled-components, vanilla-extract | Los design tokens del tenant **son** variables CSS: un solo bundle CSS sirve para todos los clientes, y el theme se inyecta inline sin rebuild. |
| **shadcn/ui** (o Radix + Tailwind) | MUI, Chakra | Headless: los componentes se copian al repo y se themedean sin pelearse con el tema por defecto de la librería. MUI no sirve para white-label. |
| **Zod** | Valibot, Yup | Esquemas compartidos entre front y back; una sola definición valida la request, el form y el render de los bloques del tema. |

## Backend / API

| Elección | Alternativas | Por qué |
|---|---|---|
| **Fastify** | Express, NestJS, Hono | Validación por schema nativo, logging con Pino integrado, plugins encapsulados = fronteras de módulo limpias. Express 5 ya está, pero Fastify es más rápido y está más opinionado. |
| **REST + OpenAPI** | GraphQL, tRPC | El consumo externo (webhooks de ML/Meta/MP, integración futura) es REST. GraphQL agrega caché y persisted queries de más para una API CRUD. |
| **Zod en el borde** | — | Requisito: toda entrada (body, query, params, webhook) se valida antes de tocar la DB. |

## Base de datos

| Elección | Alternativas | Por qué |
|---|---|---|
| **PostgreSQL 16** | MySQL, SQLite, MongoDB | RLS (requisito de aislamiento real), `jsonb` para atributos flexibles y bloques de tema, `pg_trgm` para búsqueda, índices GIN, y la posibilidad de usar `SKIP LOCKED` y CTE recursivas. Es el único que resuelve el multi-tenancy bien sin permiso a mano. |
| **Drizzle ORM** | Prisma, Kysely, SQL a pelo | (a) SQL real: las políticas RLS y el `SET LOCAL` por transacción se escriben tal cual; (b) tipos derivados del schema, sin codegen; (c) `LIMIT`/keyset pagination directo. **Prisma** es más lindo de aprender pero su soporte de RLS y de connection pooling es más frágil — y el RLS es requisito duro acá. |
| **Una base, muchos schemas** | Una base por tenant | Una base por cliente = 200 conexiones mínimo y migraciones × 200. Con RLS alcanza con un `tenant_id`. |

## Cola / background

| Elección | Alternativas | Por qué |
|---|---|---|
| **pg-boss** | BullMQ, SQS, Temporal | Corre **dentro de Postgres**: una dependencia menos, una factura menos. Ya tenés el backup, el pool y los locks de la fila. Los reintentos y el cron salen de fábrica. |
| **Migrar a BullMQ/SQS después** | — | Cuando el lag de cola supere minutos o necesites jobs de >30 min. Está encapsulado detrás de un `Queue` interface, el día que cambie es un módulo. |

## Media

| Elección | Alternativas | Por qué |
|---|---|---|
| **Cloudflare R2** | S3, Backblaze B2 | Sin egress fee (crítico: un catálogo de 300 fotos × 60 autos genera GB de egress). |
| **sharp** (en el worker) | Cloudflare Images, imgproxy | Thumbnails y AVIF/WebP generados en nuestro proceso: costo por imagen, sin lock-in. A $5/mes de media mensual, Cloudflare Images ($1/1000) no se justifica. |

## Hosting

| Pieza | Ahora | Cuándo escalar |
|---|---|---|
| Web + API + Worker + Postgres | 1 VPS (Docker Compose) | > 200 tenants → web a CDN global |
| DNS / proxy / TLS / WAF | Cloudflare Free | domains custom → Workers |
| Media | Cloudflare R2 | > 100 GB/mes → Cloudflare Images |
| **Total inicial** | **~USD 8–15/mes** | |

Detalle en `arquitectura.md` §4.

## Auth

| Elección | Alternativas | Por qué |
|---|---|---|
| **Better Auth** (email + password, sesiones en Postgres, plugin de organizaciones) | Lucia (archivada), Auth.js, casera | Trae sesiones, roles por organización y rate limiting ya resueltos y auditados. Una app de auth casera es la forma más rápida de tener una vulnerabilidad. Si en el futuro molesta, el `sessions` table ya está en nuestro schema y se cambia el proveedor en un solo módulo. |

La tabla `sessions` del DDL ya está alineada con lo que usa Better Auth.

## Testing

| Nivel | Herramienta | Por qué |
|---|---|---|
| Unit | **Vitest** | Rápido, compatible con TS, mismo runner que E2E |
| DB / RLS | **Vitest + Postgres real en Docker** (no mocks) | La RLS no se puede testear con mocks: el test tiene que levantar Postgres y probar que el tenant A no lee del B |
| E2E | **Playwright** | Un flujo de compra/llead vale más que 50 unit tests |

## Repositorio

Monorepo con **pnpm workspaces + Turborepo**:

```
dealerflow/
├─ apps/
│  ├─ web/      Next.js 15      → puerto 3000
│  ├─ api/      Fastify         → puerto 4000
│  └─ worker/   pg-boss         → sin puerto
├─ packages/
│  ├─ db/       Drizzle + schema + helpers de tenancy (SET LOCAL, RLS)
│  ├─ core/     dominio puro: types, Zod schemas, casos de uso
│  ├─ ui/       componentes base themed por tokens
│  └─ config/   tsconfig base, eslint, env validation
└─ docs/
```

Monolito modular, tres procesos. Se separa en microservicios recién cuando un
módulo lo justifique — hoy ninguno lo justifica.