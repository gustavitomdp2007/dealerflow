# Changelog

Registro de avance por fase. Cada entrada indica qué se construyó, qué se
decidió y qué quedó fuera.

---

## Fase 0 — Planificación · 2026-10-15

**Qué:** stack, arquitectura multi-tenant, modelo de datos, roadmap, mapa de
límites de las APIs externas.

**Decisiones:**
- Monolito modular (3 procesos: web, api, worker), no microservicios.
- PostgreSQL con RLS como mecanismo de aislamiento, no solo `WHERE tenant_id`.
- Cola en Postgres (pg-boss): cero dependencias extra.
- Las integraciones nunca corren en un request HTTP.

**Fuera de alcance:** app móvil, e-commerce, multi-idioma, integración con DMS.

---

## Fase 1 — Base · 2026-10-15

**Qué:** monorepo, auth con sesiones, RBAC, tenancy con RLS, migraciones, seeds,
tests de aislamiento, CI.

**Decisiones que importan:**
- Aislamiento en 3 capas: `SET LOCAL app.tenant_id` → RLS → tests.
- El pool **aborta el arranque** si la conexión de runtime es superusuario o
  tiene `BYPASSRLS`. Es el fallo más silencioso y más grave posible.
- El enrutamiento host → tenant no puede usar RLS por definición: se resuelve
  con `app.resolve_tenant_by_host()`, `SECURITY DEFINER`, que devuelve **solo
  columnas públicas** y está revocada para `PUBLIC`.
- Sesión con cookie HttpOnly y token opaco; en la base solo el SHA-256.
  Cambiar de concesionaria es crear otra sesión, nunca un parámetro.
- Se cambió Better Auth por sesiones propias (~150 líneas, aisladas detrás de
  un módulo). Razón: Better Auth exigía ajustar el esquema canónico y sumar
  fricción en dos runtimes.
- Tests con Postgres embebido: corren sin Docker y no pueden tocar datos
  reales.

**Verificado:** 32/32 tests, typecheck y build en verde, 16/16 checks del smoke
test contra la API real.

**Bugs encontrados y corregidos durante la verificación:** migrador aplicando el
schema en la base equivocada · RLS sin efecto por conexión superusuario ·
`ON CONFLICT` incompatible con policies de solo SELECT · host con puerto nunca
resolvía · `app.session_id` sin propagar · `rls_tenant_guard()` sin parámetro.

---

## Fase 2 — Stock y web pública · 2026-10-15

**Qué:** CRUD de vehículos, subida y procesamiento de imágenes, catálogo público
con filtros, ficha de vehículo, SEO, theming por cliente, captura de leads.

**Decisiones que importan:**
- **Theming:** los design tokens del tenant son variables CSS inyectadas inline
  en `<head>`. Un bundle de CSS para todos los clientes, sin rebuild por
  cliente y sin flash con el tema anterior. `parseTheme` devuelve siempre un
  `Theme` completo (no opcional): un default mal escrito se descubre en el
  typecheck, no en producción.
- **Auditoría de contraste WCAG AA** al guardar el tema: el panel avisa y
  ofrece el valor corregido en vez de dejar publicar un botón ilegible.
- **Subida de media en dos tiempos:** la API registra y responde 202; sharp
  re-codifica en el worker. La imagen se re-codifica (no se copia), así que un
  SVG con script o un PNG con payload quedan convertidos a píxeles. El
  contenido se sniffea por bytes mágicos, no por extensión. Sin EXIF.
- **Variantes fijas** (480/960/1600) en AVIF + WebP + JPEG, y blurhash como
  placeholder. El `srcset` no se recalcula por request.
- **Storage con dos drivers** (local y S3/R2) detrás de la misma interfaz.
  R2 en producción porque no cobra egress, que con un catálogo de 300 autos
  decide el costo.
- **Filtros en la query string:** compartibles, indexables y con back/forward
  nativo. SQL siempre parametrizado (hay un test que lo verifica con una
  comilla inyectada).
- **Leads con dedupe por teléfono normalizado:** el mismo teléfono que consulta
  5 autos queda como 1 lead con historial, no como 5 leads. Es el problema real
  de los CRM de concesionaria.
- **Captura de lead sin sesión ni CSRF** (no hay cookie que usar): anti-bot por
  campo trampa + rate limit por IP, que es lo que no rompe al usuario real con
  un CAPTCHA imposible.
- `schema.org/Car` con oferta real, sitemap generado desde el catálogo
  verdadero y `robots.txt` por tenant que excluye el panel.

**Verificado:** 59/59 tests, typecheck y build en verde, y la web pública
respondiendo 200 con el theme del tenant inlineado y su color aplicado.

**Fuera de esta fase:** panel de edición completa de vehículo, comparador,
favoritos, paginación keyset (hoy OFFSET con tope duro), Playwright.

---

## Próximas fases

| Fase | Estado | Alcance |
|---|---|---|
| 3 — CRM | Pendiente | Kanban, tareas, notas, timeline, captura desde WhatsApp |
| 4 — Mercado Libre | Pendiente | OAuth, import, sync, jobs, rate limit |
| 5 — Instagram | Pendiente | Conexión, copy, publish con botón |
| 6 — Super admin | Pendiente | Onboarding, planes, límites, métricas |
| 7 — Producción | Pendiente | Deploy, CI/CD, monitoreo, backups, hardening |

### Bloqueantes que no dependen del código

1. **Meta Business Manager** → Business Verification → App Review (semanas).
2. App de Mercado Libre Developers + credenciales.
3. Cuenta colectora en Mercado Pago.
4. Dominio `.com.ar` del cliente piloto en NIC Argentina.