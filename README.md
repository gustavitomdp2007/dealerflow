# DealerFlow

SaaS multi-tenant para concesionarias de autos (Argentina). Cada cliente tiene
su web con su identidad visual, catálogo sincronizado con Mercado Libre,
publicación en Instagram desde un botón, y un CRM de leads.

## Documentos

| Archivo | Qué es |
|---|---|
| `docs/arquitectura.md` | Componentes, Mermaid, resolución de dominio, aislamiento, despliegue |
| `docs/modelo-de-datos.sql` | Esquema canónico PostgreSQL con RLS. Fuente de verdad. |
| `docs/roadmap.md` | Fases, estimaciones, camino crítico |
| `docs/integraciones.md` | Límites y políticas de ML / Meta / MP / WhatsApp + legal AR |
| `docs/stack.md` | Stack elegido y por qué |
| `docs/decisiones.md` | ADRs: qué se decidió y por qué |

## Estado

- [x] **Fase 0** — Planificación
- [ ] Fase 1 — Base (repo, auth, roles, tenancy, migraciones, seeds)
- [ ] Fase 2 — Stock + web pública
- [ ] Fase 3 — CRM
- [ ] Fase 4 — Mercado Libre
- [ ] Fase 5 — Instagram
- [ ] Fase 6 — Super admin + facturación
- [ ] Fase 7 — Producción

## Arranque de la Fase 0 (no depende de código, hacelo ya)

1. **Meta Business Manager** → crear app → Business Verification → App Review.
   Es el camino crítico más largo.
2. **Mercado Libre Developers** → app, credenciales de dev, registrar callback.
3. **Mercado Pago** → cuenta colectora.
4. **NIC Argentina** → dominio para el primer cliente piloto.

## Comandos (a definir en Fase 1)

```bash
pnpm install
pnpm db:migrate      # aplica docs/modelo-de-datos.sql
pnpm db:seed         # tenant demo + 60 vehículos + leads
pnpm dev             # web :3000, api :4000, worker
pnpm test            # incluye tests de aislamiento entre tenants
```