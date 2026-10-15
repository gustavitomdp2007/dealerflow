# DealerFlow · Arquitectura

Monolito modular. Un repo, tres procesos, una base. Se separa en microservicios
recién cuando un módulo lo justifique por carga (hoy: solo imágenes y el worker
de ML/IG).

## 1. Vista de componentes

```mermaid
flowchart TB
    subgraph Edge[" borde / CDN "]
        CF[Cloudflare<br/>proxy + cache + TLS]
    end

    subgraph Run["Procesos desplegados"]
        WEB["apps/web<br/>Next.js 15 App Router<br/>web pública + panel admin"]
        API["apps/api<br/>Fastify<br/>REST + webhooks"]
        WRK["apps/worker<br/>Node + pg-boss<br/>jobs y cron"]
        NGX["Caddy<br/>TLS + host rewrite"]
    end

    subgraph Data["Datos"]
        PG[("PostgreSQL 16<br/>+ RLS + pg-boss")]
        R2[("Cloudflare R2<br/>bucket media")]
        JOB[("Cola en Postgres<br/>schema pgboss")]
    end

    subgraph Ext["Externos"]
        ML[Mercado Libre API]
        META[Meta Graph API]
        MP[Mercado Pago]
        WA[WhatsApp Cloud API]
    end

    CF --> NGX
    NGX --> WEB
    NGX --> API
    WEB --> PG
    WEB --> R2
    WEB -->|presigned PUT| R2
    API --> PG
    API --> R2
    WRK --> JOB
    JOB -.-> PG
    WRK --> R2
    WRK --> ML
    WRK --> META
    WRK --> MP
    API -.->|webhook| ML
    API -.->|webhook| META
    API -.->|webhook| MP
    WEB -.->|chat widget| WA
```

## 2. Resolución de dominio → tenant

Sin dominios personalizados primero: `{slug}.dealerflow.app.ar`. Después, dominio
propio del cliente. En ambos casos la resolución es la misma.

```mermaid
sequenceDiagram
    autonumber
    participant B as Navegador
    participant P as Caddy / Next middleware
    participant C as Cache LRU de dominio
    participant DB as PostgreSQL
    participant A as App (RSC o route handler)

    B->>P: GET https://autosdemo.cliente.com.ar/catalogo
    P->>C: lookup(host)
    alt hit (< 60s)
        C-->>P: tenant {slug, id, theme_version}
    else miss
        P->>DB: SELECT d.tenant_id, t.slug, t.theme_version<br/>FROM domains d JOIN tenants t ON t.id=d.tenant_id<br/>WHERE d.host=$1 AND d.status='active'
        DB-->>P: fila
        P->>C: guardar 60s
    end
    P->>P: request.headers['x-tenant-slug'] = slug
    P->>A: request con x-tenant-slug
    A->>DB: BEGIN; SET LOCAL app.tenant_id='<uuid>'; ...; COMMIT;
    A-->>B: HTML con los CSS custom properties del tenant inlineados
```

Reglas:

- El `tenant_id` **nunca** viaja en el body ni en la query del cliente. Se deriva
  del host (público) o de la sesión (panel).
- El header `x-tenant-slug` lo inyecta el servidor. La app ignora cualquier
  valor que venga del cliente (se sobrescribe siempre).
- La invalidación del cache es explícita: al crear/verificar un dominio o al
  cambiar el slug, se hace `revalidateTag('domains')` y se purga el LRU.
- En modo "multi-tenant en un solo dominio" (`/t/{slug}`), el middleware lee el
  path param. Útil para dev.

## 3. Aislamiento de datos: tres capas

| Capa | Qué garantiza | Qué atrapa |
|---|---|---|
| **1. Contexto** | `SET LOCAL app.tenant_id` por request, dentro de una transacción | El error humano: `WHERE tenant_id = ?` olvidado |
| **2. RLS** | Policies `USING (tenant_id = app.current_tenant_id())` | El error de SQL: un `SELECT` sin filtro no cruza datos |
| **3. Tests** | Test de aislamiento: `A` no lee nada de `B` en los 23 repos | La regresión |

Además:

- El rol `app_runtime` **no** tiene `BYPASSRLS`. El super-admin usa
  `app_platform` (con bypass) desde un proceso separado, autenticado.
- Foreign keys **compuestas** entre tablas del mismo tenant (ej.
  `vehicle_media.tenant_id` → `vehicles(tenant_id, id)`) para que sea imposible
  asociar un medio de un auto de otra concesionaria.
- Tests que intentan leer con el tenant cambiado y esperan `0 filas`.

> Nota: el DDL actual declara `vehicle_media.vehicle_id → vehicles(id)`. En Fase 2
> se agrega la FK compuesta `(tenant_id, vehicle_id) → vehicles(tenant_id, id)`.

## 4. Modelo de despliegue (costo bajo → escala)

### Inicio (0–5 concesionarias)

```
VPS Hetzner CX22 (€4.5/mes) o DigitalOcean droplet
└── docker compose
    ├── caddy (TLS automático)
    ├── postgres 16        (4 GB RAM alcanza)
    ├── apps/web
    ├── apps/api
    └── apps/worker

Cloudflare Free: proxy + DNS + caché + WAF básico
Cloudflare R2: media (sin egress fee, ~$0.015/GB)
Vercel Hobby: solo si querés el front separado (no necesario al inicio)
Total: ~USD 8–15/mes
```

### Cuándo escalar cada pieza

| Señal | Acción | Costo |
|---|---|---|
| > 100 GB de fotos | R2 → Cloudflare Images (transformaciones on-the-fly) | $1/1000 img |
| CPU de web > 70% sostenido | web a Vercel/Cloudflare, API y worker quedan en el VPS |gratis → $20 |
| Postgres RAM > 6 GB | `pgbouncer` (transaction mode) + réplicas de lectura | $25 |
| Jobs > 10k/día o cola con lag > 5 min | pg-boss → Redis/BullMQ o SQS | $20 |
| > 200 tenants | web por CDN global (Vercel Pro o Cloudflare Workers) | $20+ |
| Necesidad de SLA 99.9 | 2 VPS + LB, Postgres con réplica | $80 |

Nunca antes. El monolito modular aguanta 200+ concesionarias en una máquina
chica: el tráfico público es caché y el 95% del peso es SQL de lectura sobre
índice.

## 5. Patrón de integraciones externas

Toda llamada a Mercado Libre / Meta / Mercado Pago:

- **Fuera del request.** El request encola un job y devuelve `202 + jobId`. La
  UI hace polling a `/api/jobs/:id` o recibe el resultado por SSE.
- **Idempotencia.** Cada job lleva `idempotency_key` única; tabla `job_audit` la
  impone con un unique parcial. Repetir el job no duplica efectos.
- **Reintentos con backoff exponencial + jitter.** 5 intentos, y en el último se
  escala a DLQ (`dead_letter`) con alerta.
- **Rate limiting propio.** Un `TokenBucket` por `(tenant, provider)` en tabla
  Postgres con ventana deslizante. Además se leen las cabeceras de cuota que
  devuelven las APIs (`Retry-After`, `x-app-usage`, `x-business-use-case-usage`)
  y se ajustan dinámicamente.
- **Cifrado de tokens.** AES-256-GCM con clave en variable de entorno (HSM/KMS
  cuando haya facturación real). `key_version` para rotar.
- **Refresco proactive.** Job diario que refresca los tokens antes de que
  expiren, no en el momento del 401.
- **Circuit breaker.** 5 fallos consecutivos de auth → `integrations.status =
  'error'`, se corta el job y se notifica al cliente.

```mermaid
sequenceDiagram
    autonumber
    participant U as Usuario (panel)
    participant A as API
    participant Q as Cola (pg-boss)
    participant W as Worker
    participant ML as Mercado Libre

    U->>A: "Publicar en Instagram" (o "Sincronizar ahora")
    A->>A: validar permiso (role) + feature flag del plan
    A->>Q: enqueue ml.sync {tenantId, mode:'stock'}
    A-->>U: 202 {jobId}

    W->>ML: GET /users/{id}/items/search (con backoff)
    ML-->>W: 200 items
    W->>W: calcular sync_hash, diff, upsert
    W->>W: BEGIN; SET LOCAL app.tenant_id=...; upsert...; COMMIT;
    W->>Q: job siguiente (chunk) o fin
    W->>A: job_audit = success
    U->>A: GET /api/jobs/:id → {done, stats}
```

## 6. Theming sin flash ni rebuild

1. `tenants.theme` = design tokens en JSON (color, tipografía, radio, sombra,
   motion, textura).
2. Un único componente `ThemeProvider` que convierte los tokens a custom
   properties CSS y las inyecta **inline en `<head>`** con un nonce de CSP.
3. Tailwind referencia las variables: `bg-surface text-onSurface rounded-card`.
   Un solo bundle CSS para todos los tenants.
4. Tipografías **self-hosted por tenant** (woff2 en R2 + `@font-face` dinámico)
   para no depender de Google Fonts ni filtrar requests.
5. Secciones del home: `site_pages.blocks` como union discriminado validado con
   Zod. Un renderer genérico.
6. `theme_version` entra en la clave de caché → cambiar el tema purga solo lo
   de ese tenant.

## 7. Catálogo: paginación y SEO

- Filtros viven **en la URL** (`?marca=toyota&precio_min=8000000&orden=precio_asc`).
  Compartible, indexable, back/forward nativo.
- **Keyset/cursor** internamente (índice `(tenant_id, price, id)`) para no
  por grandes paginaciones desde el OFFSET en catálogos grandes; **número de página** derivado para SEO.
- `rel="prev"/"next"` + canonical por combinación de filtros → sin infinite crawl.
- Datos estructurados `schema.org/Car` con `offers` (VehicleOffer),
  `mileageFromOdometer`, `fuelType`, `vehicleModelDate` → habilita rich results
  y Google Shopping.
- Sitemap por tenant desde el catálogo real, con `lastmod` real.

## 8. Checklist de "no microservicios"

- Un repo, un `docker compose`, una base.
- Módulos con frontera clara por carpeta (`src/modules/{tenancy,vehicles,crm,ml,ig,...}`),
  comunicándose por interfaces, no por imports cruzados.
- Extracción a servicio real solo si: (a) carga propia > 30% del total, (b)
  necesidad de deploy independiente, o (c) requisito de compliance aislado.
  Hoy ninguno aplica. El worker **ya** es un proceso separado: por eso
  Postgres+Node en el mismo host no se bloquean los event loops.