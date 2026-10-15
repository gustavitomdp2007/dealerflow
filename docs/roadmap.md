# Roadmap y estimaciones

Estimaciones para **1 dev senior a tiempo completo con asistencia de IA**.
Días hábiles. No incluyen esperas de terceros (revisión de Meta, aprobación de
Mercado Pago, alta de dominio).

| Fase | Contenido | Dev | Total | Riesgo |
|---|---|---|---|---|
| **0. Planificación** | Stack, arquitectura, modelo de datos, roadmap | 3 | 3 | Bajo |
| **1. Base** | Monorepo, env, DB, migraciones, auth, roles, tenancy, seeds, CI | 8 | 11 | Bajo |
| **2. Stock + web** | CRUD, uploads, media pipeline, web pública, filtros, ficha, SEO, theming | 18 | 29 | Medio |
| **3. CRM** | Leads, kanban, tareas, notas, timeline, form de consulta, widget WA | 12 | 41 | Bajo |
| **4. Mercado Libre** | OAuth, import, sync, jobs, reintentos, rate limit | 15 | 56 | **Alto** |
| **5. Instagram** | Conexión, copy, publish con botón, reintentos | 8 | 64 | **Alto** |
| **6. Super admin** | Onboarding, planes, límites, MP, métricas | 10 | 74 | Medio |
| **7. Producción** | Deploy, CI/CD, monitoreo, backups, hardening, plan de escala | 10 | 84 | Medio |

**~84 días hábiles ≈ 17 semanas ≈ 4 meses** hasta producción con las tres
integraciones.

## Camino crítico y paralelizables

```mermaid
gantt
    dateFormat YYYY-MM-DD
    axisFormat %b

    section Producto
    Fase 0 Planificación   :f0, 2026-01-05, 3d
    Fase 1 Base             :f1, after f0, 8d
    Fase 2 Stock + web      :f2, after f1, 18d
    Fase 3 CRM              :f3, after f2, 12d
    Fase 4 Mercado Libre    :f4, after f3, 15d
    Fase 5 Instagram        :f5, after f4, 8d
    Fase 6 Super admin      :f6, after f5, 10d
    Fase 7 Producción       :f7, after f6, 10d

    section Externos (no bloquean código)
    Meta Business Verify    :m1, 2026-01-05, 21d
    Meta App Review         :m2, after m1, 21d
    ML Dev/Prod app keys    :ml1, 2026-01-05, 5d
    Mercado Pago colector   :mp1, after f4, 7d
```

**Lo que hay que arrancar HOY y no depende de escribir código:**

1. Crear la app en Meta Business Manager, BUSINESS VERIFICATION (es lo que más
   tarda, y sin eso no hay Instagram).
2. Crear la app en Mercado Libre Developers y obtener credenciales de dev.
3. Abrir la cuenta colectora en Mercado Pago.
4. Registrar el dominio `.com.ar` para el primer cliente piloto.

Si se hace en la semana 1, la revisión de Meta termina antes de la Fase 5. Si se
hace en la semana 40, bloquea la Fase 5 entera.

## Hitos de valor entregable

| Cuándo | Qué se puede cobrar / mostrar |
|---|---|
| Fin Fase 1 | Demo interna: login, roles, dos tenants aislados |
| Fin Fase 2 | **Primer cliente piloto** con su web completa y stock cargado |
| Fin Fase 3 | CRM usable por el cliente (esto solo, ya vale plata) |
| Fin Fase 4 | El cliente publica solo desde la plataforma + sincroniza con ML |
| Fin Fase 5 | Botón "publicar en Instagram" |
| Fin Fase 6 | Cobro recurrente automático + onboarding autoservicio |
| Fin Fase 7 | Vendible a unconcesionario más |

## Qué se puede paralizar

- **Fase 5 (Instagram)**: si App Review se demora, se puede lanzar sin ella. La
  web, el CRM y ML son el 80% del valor.
- **Fase 6 (facturación automática)**: arranca con transferencia y alta manual.
- **Multi-idioma**: fuera del alcance. Argentina primero.

## Qué NO está en el roadmap (y por qué)

| Feature | Por qué no |
|---|---|
| **Republicación automática en ML** | Zona gris en ToS y sin endpoint oficial (ADR-002). Función futura opt-in |
| App mobile nativa | El dealer usa el celular pero entra al panel web; nativa es otro producto |
| Checkout / reserva online con seña | Fase 4+, requiere DNI/CUIT y verificación de identidad (AFIP), y antifraude |
| Mapa de precios / BMW used certified | No es el producto |
| Notificaciones push | Se resuelve con email + WhatsApp |
| Facturación electrónica AFIP | Necesaria solo si facturamos nosotros; hoy cada dealer factura lo suyo |
| Integración con dealer management (DMS) | Los DMS son cerrados y caros; la integración se hace con CSV |

## Riesgos de calendario

| Riesgo | Impacto | Mitigación |
|---|---|---|
| Meta App Review se demora 6+ semanas | Fase 5 se corre | Arrancar el Review en semana 1; lanzar sin IG si hace falta |
| ML cambia la API de items | Fase 4 | Todo detrás de un adaptador `MarketplaceProvider`; el resto del código no lo toca |
| Un cliente pide "diseño totalmente a medida" | +1 semana por cliente | Precio aparte; límite de 1 ronda de revisiones incluida |
| El primer cliente quiere algo no contemplado | +2 semanas | Contrato con alcance cerrado y lista de exclusiones |