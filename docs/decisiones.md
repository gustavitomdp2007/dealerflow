# Registro de decisiones (ADR)

Decisiones tomadas con el cliente. Se actualizan, no se borran: lo que cambia se
agrega abajo.

---

## ADR-001 · Repo privado en GitHub

**Estado:** aceptada · 2026-10-15

El proyecto vive en `D:\Datos\agenteia\dealerflow` y su espejo privado en
GitHub (`gustavitomdp2007/dealerflow`, sin visibilidad pública).

**Por qué privado:** el schema, los precios y la lógica de integraciones son
propiedad intelectual del negocio. Además evita exponer el roadmap comercial.

---

## ADR-002 · Republicación en Mercado Libre = función futura, opt-in

**Estado:** aceptada · 2026-10-15

La "renovación automática" de publicaciones en Mercado Libre **no se implementa en
el MVP**. Queda registrada como funcionalidad futura, desactivada.

Lo que **sí** se implementa en Fase 4 (todo soportado por la API):

- Importar las publicaciones del cliente.
- Sincronizar precio, disponibilidad y estado (`status: active`).
- Reactivar avisos pausados por el propio cliente.
- Refresco manual ("sincronizar ahora") desde el panel.

Lo que **no** se hace todavía: manipular la fecha de publicación para que el
aviso figure como nuevo.

**Por qué:** no existe (que yo sepa) un endpoint oficial de "relist" en Mercado
Libre, y Cualquier técnica para alterar la fecha de publicación es zona gris en
términos y puede traer sanciones para la cuenta del cliente. Además, todavía no
está validado el modelo de negocio: no vale la pena construir una función que
depende de un comportamiento no soportado antes de tener el primer cliente.

**Cuándo se reconsidera:** cuando haya al menos 3 clientes pagando y la función
esté incluida explícitamente en un contrato. Antes de escribir una línea, hay que
verificar en la documentación oficial si ML expone alguna operación de este tipo
y revisarlo con un asesor legal.

**Alternativa que sí se recomienda al cliente:** ML Ads con presupuesto bajo,
rotación real de contenido (fotos y copy) y precio/disponibilidad al día. Eso
sube la visibilidad sin tocar nada que no esté soportado.

---

## ADR-003 · El cliente publica en Mercado Libre con su propia cuenta

**Estado:** aceptada · 2026-10-15

Cada concesionaria conecta **su propia cuenta vendedora personal de Mercado
Libre** vía OAuth. La plataforma no publica en nombre de la cuenta del cliente con
credenciales propias.

**Consecuencias de diseño:**

- El `user_id` que devuelve el token OAuth es el dueño de esas publicaciones. Se
  guarda en `integrations.external_user_id` y se usa para acotar todas las
  llamadas.
- Cada tenant tiene su propia fila en `oauth_tokens` y su propia cuota de API.
  No hay un "dueño de cuenta" global que pueda ver publicaciones de otro dealer.
- Si el dealer rota su contraseña de ML o revoca la app, se marca la integración
  como `revoked` y se le avisa. Nunca se guarda la contraseña del cliente.
- El flujo de autorización es por tenant: el `state` del OAuth va firmado y
  atado al `tenant_id` + `user_id` que inició el flujo, para que un token no
  pueda terminar asociado a otra concesionaria.

**Riesgo a verificar en Fase 4:** los límites de la API de Mercado Libre para
apps de terceros y apps sin publicar con credenciales propias. Si el cliente
tienefewer publicaciones de las esperadas, el import se hace por paginación y
con backoff.

---

## ADR-004 · Mercado primero como implementación

**Estado:** aceptada · 2026-10-15

El código no asume país: moneda, IVA, dominios y el prefijo del subdomain salen
de `tenants.currency` y de la configuración del deploy. El primer mercado es
Argentina, pero la lógica de negocio no queda atada a AFIP ni a `.com.ar`.

**Por qué:** cambiar esto más adelante, cuando ya haya clientes, implica
migración de datos.

---

## ADR-005 · Facturación: sin AFIP en el MVP

**Estado:** aceptada · 2026-10-15

Cada concesionaria factura sus ventas por su cuenta (ya está inscripta, ya tiene
CUIT). Nosotros cobramos la suscripción de la plataforma como servicio, con
Mercado Pago o transferencia, y emitimos factura desde el proveedor con el que
contratemos.

**Por qué:** meter Facturación electrónica (AFIP) en el MVP agrega un proyecto
paralelo completo, con sus propias credenciales y certificados, sin aportar valor
al producto.

**Se reconsidera cuando:** haya que emitir factura a clientes corporativos que
exijan factura A/B.

---

## ADR-006 · Subdominio primero, dominio propio después

**Estado:** aceptada · 2026-10-15

En el MVP cada dealer vive en `{slug}.dealerflow.app.ar`. Los dominios propios
(`www.cliente.com.ar`) se habilitan en Fase 3, una vez que haya al menos un
cliente piloto que lo pida.

**Por qué:** los dominios `.com.ar` requieren registro en NIC Argentina, que
tiene su propio tiempo, y cada dominio custom necesita verificación por DNS.

---

## Decisiones abiertas (pendientes de respuesta)

- Identidad visual: ¿el panel se muestra como `DealerFlow` o 100% white-label
  desde el día 1?
- ¿Alta de stock: el dealer carga sus autos en el panel, o los importamos nosotros
  desde un CSV en el primer onboarding?
- ¿Autenticación social (Google / Meta) para los usuarios del panel, o solo email
  y contraseña?