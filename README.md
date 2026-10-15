# DealerFlow

SaaS multi-tenant para concesionarias de autos. Cada cliente tiene su web con su
identidad visual, catálogo sincronizado con Mercado Libre, publicación en
Instagram y un CRM de leads.

## Estado

- [x] **Fase 0** — Planificación
- [x] **Fase 1** — Base: repo, auth, roles, tenancy con RLS, migraciones, seeds
- [ ] Fase 2 — Stock + web pública
- [ ] Fase 3 — CRM
- [ ] Fase 4 — Mercado Libre
- [ ] Fase 5 — Instagram
- [ ] Fase 6 — Super admin + facturación
- [ ] Fase 7 — Producción

## Arranque rápido

```bash
pnpm install
pnpm secrets                 # genera SESSION_SECRET y TOKEN_ENCRYPTION_KEY
cp .env.example .env         # (en Windows: Copy-Item .env.example .env)

# Base de datos: Docker, o Postgres embebido si no tenés Docker
pnpm db:up                   # docker compose (recomendado)
pnpm db:embedded -- --seed   # alternativa sin Docker, ya con seed

pnpm db:migrate
pnpm db:seed

pnpm dev                     # web :3000, api :4000, worker
pnpm test                    # 32 tests, incluye aislamiento entre tenants
pnpm exec tsx scripts/smoke.ts   # smoke test contra la API corriendo
```

### Accesos del seed

| Rol | Email | Password |
|---|---|---|
| Platform admin | `admin@dealerflow.app` | `plataforma-dev-2026` |
| Dueño de Autos Demo | `admin@autosdemo.com.ar` | `dealerflow-dev-2026` |
| Vendedor de Autos Demo | `vendedor@autosdemo.com.ar` | `dealerflow-dev-2026` |
| Admin de Motor Sur | `admin@motorsur.com.ar` | `dealerflow-dev-2026` |

Las webs públicas se sirven por subdominio:
`http://autosdemo.dealerflow.localhost:3000` y `http://motorsur.dealerflow.localhost:3000`.

> En Chrome y Firefox `*.localhost` resuelve solo. Con otro navegador, agregar
> `127.0.0.1 autosdemo.dealerflow.localhost motorsur.dealerflow.localhost` al
> hosts del sistema.

## Estructura

```
apps/
  api/       Fastify: REST + webhooks. Puerto 4000.
  web/       Next.js 15: web publica por tenant + panel. Puerto 3000.
  worker/    pg-boss: colas y cron. Sin puerto.
packages/
  config/    Validacion de entorno (Zod). Falla en el arranque, no despues.
  db/        Pool, contexto de tenant, migraciones SQL, esquema Drizzle.
  core/      Dominio: auth, RBAC, resolucion de tenant, validacion, errores.
docs/
  arquitectura.md       Componentes, Mermaid, despliegue, umbrales de escalado
  modelo-de-datos.sql   Esquema canonico (referencia; lo canonico son migrations/)
  stack.md              Stack elegido y descartados
  roadmap.md            Fases, estimaciones, camino critico
  integraciones.md      Limites y politicas de ML / Meta / MP / WhatsApp
  decisiones.md         ADRs
test/
  aislamiento.test.ts   Tests de RLS entre tenants (la capa 3 de las 3)
  core.test.ts          Passwords, RBAC, telefonos AR, slugs
```

## Aislamiento: las 3 capas

El multi-tenancy no se resuelve con una sola defensa. Son tres:

1. **Contexto** — `withTenant()` hace `SET LOCAL app.tenant_id` en una
   transaccion. El tenant sale del host o de la sesion, nunca del body.
2. **RLS** — `app.rls_tenant_guard(tenant_id)` en las 24 tablas tenant-scoped.
   Aunque se olvide un `WHERE`, la base no devuelve filas ajenas.
3. **Tests** — `test/aislamiento.test.ts` verifica que A no lee nada de B, que
   un UPDATE de A no toca B, y que la FK compuesta impide colgar media de un
   auto de otro tenant.

Además, el pool **aborta el arranque** si la conexión de runtime es
superusuario o tiene `BYPASSRLS`: es el fallo más silencioso y más grave
posible, y no puede quedar en manos de la configuración.

El enrutamiento (host → tenant) no puede usar la capa 1 ni la 2 por definición.
Por eso existe `app.resolve_tenant_by_host()`, una función `SECURITY DEFINER`
que devuelve **solo** columnas públicas y está revocada para `PUBLIC`.

## Variables de entorno

Ver `.env.example`. Las críticas:

| Variable | Para qué |
|---|---|
| `DATABASE_URL` | Rol **sin** BYPASSRLS. Si apunta a un superusuario, todo el aislamiento es decorativo. |
| `DATABASE_ADMIN_URL` | Rol dueño, solo para migrar. Nunca en runtime. |
| `SESSION_SECRET` | 32 bytes base64. Firma los tokens de plataforma (OAuth state, invitaciones). |
| `TOKEN_ENCRYPTION_KEY` | 32 bytes base64. AES-256-GCM para tokens de terceros. |
| `RESERVED_DOMAIN` | Sufijo bajo el que se sirven los subdominios de tenant. |

## Tests

```bash
pnpm test              # Postgres embebido, se crea y borra sola
pnpm test:watch
```

La suite levanta un Postgres real embebido, corre las migraciones de cero y
destruye la base al terminar. No necesita Docker, y no puede tocar datos
reales: fuerza el nombre `dealerflow_test`.

Si preferís usar tu propio Postgres:

```bash
TEST_DATABASE_ADMIN_URL=postgres://postgres:postgres@localhost:5432/postgres pnpm test
```

## Coste de infraestructura

~USD 8–15/mes en el escenario inicial (1 VPS + R2 + Cloudflare Free). Los
umbrales de escalado están en `docs/arquitectura.md` §4.

## Pendiente que no depende del código

1. **Meta Business Manager** → Business Verification → App Review. Es el camino
   crítico más largo (semanas) y sin eso no hay Instagram.
2. App de Mercado Libre Developers + credenciales de dev.
3. Cuenta colectora en Mercado Pago.
4. Dominio `.com.ar` del cliente piloto en NIC Argentina.