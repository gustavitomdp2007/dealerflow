# Límites, políticas y riesgos de las APIs externas

> **Esto no es documentación oficial.** Es un resumen de lo que se sabe y, sobre
> todo, de lo que **hay que verificar antes de prometerle algo a un cliente**.
> Cuando marco `⚠ VERIFICAR`, la decisión queda bloqueada hasta chequear la doc.

---

## 1. Mercado Libre

### Lo que se conoce

- **OAuth 2.0** en `https://auth.mercadolibre.com.ar/authorization` y token en
  `POST https://api.mercadolibre.com/oauth/token`.
  El refresh es el mismo endpoint con `grant_type=refresh_token` + `client_id` +
  `client_secret` + `refresh_token`. El access token expira (~6 h).
- Recursos relevantes: `GET /users/{id}/items/search`, `GET /items/{id}`,
  `PUT /items/{id}`, `GET /sites/{SITE}/search`, y el catálogo de productos
  `GET /products/{id}` (autos usan atributos de vehículo).
- Un Concesionario es un **usuario vendedor**, no una cuenta de empresa
  separada. El `user_id` que devuelve el token es el que manda.

### Decisiones abiertas ⚠ VERIFICAR

| Tema | Por qué importa | Qué chequear |
|---|---|---|
| **Import masivo** | Si el dealer tiene 400 publicaciones, ¿hay endpoint de paginación masiva o hay que ir item por item? | Doc de `/users/{id}/items/search` (límite de paginación y de resultados) |
| **Categoría autos** | El id de categoría de vehículos y el esquema de atributos cambian por país | `GET /categories/{MLM}` y atributos del category tree |
| **Scope del token** | El flujo devuelve `scope`; saber exactamente qué pide | Respuesta real del endpoint de token |
| **"Publicar en Autos" de ML** | ML tiene un programa de dealers; si el cliente entra por ahí, hay reglas y una API distintas | Documentación del programa Concesionarios de ML |

### Republicación automática → **FUERA DEL MVP** (ver ADR-002)

El pedido original era "renovar publicaciones cada cierto tiempo para que figuren
como recién publicadas". Decisión tomada: **no se implementa**. Queda como
función futura, opt-in y desactivada.

El problema de fondo es que hay que separar tres cosas:

1. **Reactivar un aviso pausado** (`PUT /items/{id}` con `status: "active"`).
   Legítimo: es lo que corresponde cuando el stock volvió.
2. **Actualizar precio y disponibilidad** (`price`, `available_quantity`).
   Legítimo, y de hecho mantiene el ranking de la publicación.
3. **"Refrescar" la fecha de publicación** para figurar como nuevo. **Zona gris.**
   - No hay (que yo sepa) un endpoint oficial de "relist".
   - Cualquier técnica para manipular la fecha de publicación es, en el mejor
     caso, no soportada, y en el peor, una violación de términos y motivo de
     penalización **de la cuenta del cliente**.

**Lo que hace el MVP (Fase 4):** importar, sincronizar precio/disponibilidad/
estado, reactivar pausados y refresco manual desde el panel. Todo vía la API
oficial.

**Lo que se le recomienda al cliente en su lugar:** ML Ads
(`mercadolibreads`) con presupuesto bajo, rotación real de contenido (fotos y
copy), y precio/disponibilidad al día.

**Cuándo se evalúa:** con 3+ clientes pagando y la función incluida en contrato.
Antes de escribir una línea hay que confirmar en la doc oficial si ML expone
alguna operación de este tipo, y revisarlo con un asesor legal.

### Cuenta vendedora del cliente (ver ADR-003)

Cada dealer conecta **su propia cuenta vendedora** por OAuth. El `user_id` del
token define el scope de todo. Nunca se guarda la contraseña del cliente, y si
revoca la app la integración pasa a `revoked` y se le avisa.

### Rate limits

- ML usa un esquema de **"puntos"** por llamada, con cuotas por usuario y
 y por aplicación. Sin token de OAuth los límites son muy agresivos (por IP).
- Ante `429`/`403`: backoff exponencial con jitter, respetar `Retry-After` si
  viene, y **no reintentar a ciegas** un `PUT` (podría duplicar).
- La importación inicial se hace en **chunks** encolados, no en el request.
- ⚠ Los números concretos de cuota cambian. El código lo va a leer de las
  respuestas y ajustar, no hardcodear.

### Webhooks

- ML **no** tiene un webhook genérico de "mi item cambió". El camino real es
  polling (`next_sync_at` por listing, con jitter) + un refresco manual
  on-demand desde el panel.
- La tabla `external_events` queda para lo que sí llegue por webhook (Mercado
  Pago sí los tiene; Meta sí).

---

## 2. Meta / Instagram

### Requisitos duros

| Requisito | Detalle |
|---|---|
| **Business Verification** | Obligatoria para usar APIs en cuentas de terceros. Se hace en Meta Business Manager con documentación de la empresa. |
| **App Review** | Los scopes de publicación (`instagram_basic` + permiso de publicación) no están disponibles en "Development mode" salvo para activos propios. Hay que pasar la revisión de la app. |
| **Tipo de cuenta IG** | Debe ser **Business** o **Creator** (no Personal). |
| **Página de Facebook** | La cuenta IG debe estar conectada a una Page. |
| **Imagen pública** | Meta **descarga** la imagen desde una URL pública. Si el bucket es privado hay que servir una signed URL con TTL suficiente. |

### Endpoint de publicación (a verificar la versión vigente)

El flujo clásico de imagen única es de dos pasos:

1. Crear contenedor: `POST /{ig-user-id}/media` con `media_type=IMAGE`,
   `image_url=<url pública>`, `caption=<texto>` → devuelve `creation_id`.
2. Publicar: `POST /{ig-user-id}/media_publish` con
   `creation_id` → devuelve `id` del medio.

⚠ **Meta cambió este flujo varias veces** (deprecando `image_url` directo hacia
`media` + `children`; y migrando de Facebook Login a Facebook Login for Business /
Instagram Login). Hay que confirmar en la Graph API actual:

- La **versión** vigente (v18+ era lo reciente; hoy puede ser v21/v22).
- Si el flujo de imagen única sigue siendo `media` + `media_publish`, o si exige
  `children` siempre.
- Si el login correcto para una app nueva es **Instagram API with Instagram
  Login** en vez de Facebook Login.
- Los nombres exactos de los permisos de publicación.

**Esto define si arrancamos la Fase 5 antes o después del Review.** Mi consejo:
**empezar el Review de la app en Fase 0**, porque tarda semanas y es
independiente del código.

### Límites y quotas

- Meta expone el uso en headers: `x-app-usage` y
  `x-business-use-case-usage`. Se leen y se ajusta el bucket dinámicamente.
- Publicar es una operación cara: el bucket por defecto es conservador y se
  sube solo cuando la API dice que hay margen.
- Errores typical: `#2 Temporary issue` → retry; `#4 Application limit
  reached` → cooldown largo y alerta; `#190 Access token expired` → refresh.
- Webhooks de IG: comentarios, menciones, mensajes. Se registran apuntando al
  endpoint de la API y se verifica el subscribe en el dashboard de la app.

---

## 3. Mercado Pago (suscripciones)

- Cobro recurrente vía **preapproval / preapproval_plan** (el "suscripciones" de
  MP). El alta de un plan de suscripción requiere que la cuenta colectora tenga
  el producto habilitado, que en algunos casos requiere **solicitud/approval**.
- ⚠ **VERIFICAR**: si el producto de suscripción automática está disponible para
  una cuenta nueva, qué hace falta (alta como recolector, aprobación, o si hay
  que cobrar por otro lado).
- Mientras tanto: **cobro por transferencia / link de pago manual** + alta
  manual del plan. La tabla `subscriptions` ya soporta `provider = 'manual'`, así
  que el diseño no se rompe.
- Webhooks: sí existen (`payment`, `subscription`). Firma del header
  `x-signature` para validar que el request venga de MP. Hay que verificar el
  formato exacto del secreto y del HMAC.

---

## 4. WhatsApp

- **No está en el alcance de las fases tal como lo planteaste**, y por una razón
  concreta: la conversación con el cliente final (sus ventas) no se puede hacer
  desde una cuenta de WhatsApp de terceros sin violar los términos de la plataforma
  — una app no puede actuar en nombre del usuario sin WhatsApp Business API y
  revisión.
- Lo que **sí** va en el MVP:
  - Botón de WhatsApp con mensaje precargado (`wa.me`) → lead en el CRM con
    `source = 'whatsapp'`.
  - Link de WhatsApp en la web y en las publicaciones de IG.
- Lo que **requiere** API oficial:
  - Enviar mensajes desde nuestro número al cliente (Cloud API, plantillas
    aprobadas, conversación de 24 h).
  - Responder leads que llegan por el WhatsApp del dealer → necesita que el
    dealer migre a Cloud API con su propio WABA.

**Decisión**: Fase 3 captura el lead desde el formulario y desde el botón de
WhatsApp. La integración bidireccional real es una fase posterior que depende de
que el cliente tenga Cloud API.

---

## 5. Legal /ARG (mínimo viable)

- **Ley 25.326** de Protección de Datos Personales: los leads son datos
  personales. Hace falta: aviso de privacidad, checkbox de consentimiento con
  timestamp (`leads.consent_at`), y política de retención/exporta/borrado.
- **Dominios `.com.ar`**: registro a nombre del cliente en NIC Argentina. En el
  MVP usamos subdominio propio (ADR-006).
- **Facturación**: nosotros **no** emitimos factura electrónica al cliente
  (ADR-005); cada dealer factura sus ventas. La suscripción a la plataforma se
  cobra por Mercado Pago o transferencia.
- **Cookies / analítica**: banner de consentimiento si hay tracking (PLP, GA,
  píxeles de Meta).

---

## 6. Checklist "esto hay que verificar antes de vender"

- [ ] ML: endpoint de importación masiva y su paginación real
- [ ] ML: schema de atributos de la categoría vehículos (por país)
- [ ] ML: cuota de puntos actual para apps de terceros
- [ ] ML: si existe alguna operación **oficial** de relist (para el ADR-002 futuro)
- [ ] Meta: versión vigente de Graph API y flujo de publicación de imagen
- [ ] Meta: nombre final del permiso de publicación
- [ ] Meta: usar Facebook Login for Business o Instagram Login (app nueva)
- [ ] Meta: tiempo estimado de App Review + Business Verification
- [ ] MP: disponibilidad del producto de suscripción automática para cuenta nueva
- [ ] MP: firma del webhook (formato del secreto y del HMAC)
- [ ] Cuánto tarda una revisión de negocio de Meta en Argentina

Verdictos bloqueantes marcados arriba están revisados en Fase 4 antes de tocar
código de ML, y en Fase 5 antes de escribir el de IG.