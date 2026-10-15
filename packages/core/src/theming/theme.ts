import { z } from 'zod';

/**
 * Motor de identidad visual.
 *
 * `tenants.theme` es un documento JSON de design tokens. Este modulo lo valida
 * con Zod, lo completa con defaults y lo traduce a custom properties CSS.
 *
 * Decisión de tipos: el schema acepta campos parciales (el tenant puede subir
 * solo el color primario), pero el tipo `Theme` que sale de `parseTheme` es
 * COMPLETO. Si `Theme` fuera opcional, cada componente tendria que hacer
 * `theme.color?.primary ?? '#000'` y un default equivocado se descubre en
 * produccion, no en el typecheck.
 */

const hex = z
  .string()
  .regex(/^#[0-9a-fA-F]{3,8}$/, 'Color hexadecimal invalido')
  .default('');

const colorSchema = z
  .object({
    primary: hex,
    primaryContrast: hex,
    surface: hex,
    onSurface: hex,
    muted: hex,
    border: hex,
    success: hex,
    danger: hex,
  })
  .partial();

const fontTokenSchema = z
  .object({
    family: z.string().min(1).max(80).optional(),
    source: z.enum(['system', 'uploaded', 'google']).optional(),
    weights: z.array(z.number().int().min(100).max(900)).max(4).optional(),
  })
  .optional();

const inputSchema = z
  .object({
    color: colorSchema.default({}),
    font: z
      .object({
        display: fontTokenSchema,
        body: fontTokenSchema,
        displayScale: z.number().min(1.05).max(1.6).optional(),
      })
      .default({}),
    shape: z
      .object({
        radius: z.number().min(0).max(40).optional(),
        borderWidth: z.number().min(0).max(6).optional(),
      })
      .default({}),
    motion: z
      .object({
        enabled: z.boolean().optional(),
        duration: z.number().min(0).max(2000).optional(),
      })
      .default({}),
    layout: z
      .object({
        container: z.enum(['narrow', 'default', 'wide', 'full']).optional(),
        headerStyle: z.enum(['classic', 'centered', 'minimal']).optional(),
        cardStyle: z.enum(['photo', 'table', 'compact']).optional(),
      })
      .default({}),
  })
  .default({});

export interface Theme {
  color: {
    primary: string;
    primaryContrast: string;
    surface: string;
    onSurface: string;
    muted: string;
    border: string;
    success: string;
    danger: string;
  };
  font: {
    display: { family: string; source: 'system' | 'uploaded' | 'google'; weights: number[] };
    body: { family: string; source: 'system' | 'uploaded' | 'google'; weights: number[] };
    displayScale: number;
  };
  shape: { radius: number; borderWidth: number };
  motion: { enabled: boolean; duration: number };
  layout: {
    container: 'narrow' | 'default' | 'wide' | 'full';
    headerStyle: 'classic' | 'centered' | 'minimal';
    cardStyle: 'photo' | 'table' | 'compact';
  };
}

export const DEFAULT_THEME: Theme = {
  color: {
    primary: '#1d4ed8',
    primaryContrast: '#ffffff',
    surface: '#ffffff',
    onSurface: '#111418',
    muted: '#5b6472',
    border: '#e6e8ec',
    success: '#22c55e',
    danger: '#b42318',
  },
  font: {
    display: { family: 'system-ui, sans-serif', source: 'system', weights: [400, 700] },
    body: { family: 'system-ui, sans-serif', source: 'system', weights: [400, 600, 700] },
    displayScale: 1.25,
  },
  shape: { radius: 10, borderWidth: 1 },
  motion: { enabled: true, duration: 180 },
  layout: { container: 'wide', headerStyle: 'classic', cardStyle: 'photo' },
};

/**
 * Normaliza un theme guardado. Nunca tira: un theme corrupto no puede dejar
 * sin web a un cliente, asi que se descarta y se vuelve al default.
 */
export function parseTheme(input: unknown): Theme {
  const result = inputSchema.safeParse(input ?? {});
  // Tipado explicito: si el parseo falla se usa el objeto vacio del schema,
  // no un {} suelta que romperia la inferencia.
  const v: z.infer<typeof inputSchema> = result.success
    ? result.data
    : inputSchema.parse({});
  const d = DEFAULT_THEME;

  const pickHex = (value: string | undefined, fallback: string): string =>
    value && /^#[0-9a-fA-F]{3,8}$/.test(value) ? value : fallback;

  return {
    color: {
      primary: pickHex(v.color?.primary, d.color.primary),
      primaryContrast: pickHex(v.color?.primaryContrast, d.color.primaryContrast),
      surface: pickHex(v.color?.surface, d.color.surface),
      onSurface: pickHex(v.color?.onSurface, d.color.onSurface),
      muted: pickHex(v.color?.muted, d.color.muted),
      border: pickHex(v.color?.border, d.color.border),
      success: pickHex(v.color?.success, d.color.success),
      danger: pickHex(v.color?.danger, d.color.danger),
    },
    font: {
      display: {
        family: v.font?.display?.family ?? d.font.display.family,
        source: v.font?.display?.source ?? d.font.display.source,
        weights: v.font?.display?.weights ?? d.font.display.weights,
      },
      body: {
        family: v.font?.body?.family ?? d.font.body.family,
        source: v.font?.body?.source ?? d.font.body.source,
        weights: v.font?.body?.weights ?? d.font.body.weights,
      },
      displayScale: v.font?.displayScale ?? d.font.displayScale,
    },
    shape: {
      radius: v.shape?.radius ?? d.shape.radius,
      borderWidth: v.shape?.borderWidth ?? d.shape.borderWidth,
    },
    motion: {
      enabled: v.motion?.enabled ?? d.motion.enabled,
      duration: v.motion?.duration ?? d.motion.duration,
    },
    layout: {
      container: v.layout?.container ?? d.layout.container,
      headerStyle: v.layout?.headerStyle ?? d.layout.headerStyle,
      cardStyle: v.layout?.cardStyle ?? d.layout.cardStyle,
    },
  };
}

export interface ThemeAudit {
  ok: boolean;
  warnings: Array<{ token: string; message: string; suggested?: string }>;
}

/** Revisa contraste antes de publicar un theme. */
export function auditTheme(theme: Theme): ThemeAudit {
  const warnings: ThemeAudit['warnings'] = [];

  const bodyRatio = contrastRatio(theme.color.surface, theme.color.onSurface);
  if (bodyRatio < 4.5) {
    warnings.push({
      token: 'color.onSurface',
      message: `Contraste ${bodyRatio.toFixed(2)}:1; se necesita 4.5:1 para texto normal`,
      suggested: DEFAULT_THEME.color.onSurface,
    });
  }

  const buttonRatio = contrastRatio(theme.color.primary, theme.color.primaryContrast);
  if (buttonRatio < 4.5) {
    warnings.push({
      token: 'color.primaryContrast',
      message: `Contraste del boton ${buttonRatio.toFixed(2)}:1; se necesita 4.5:1`,
      suggested: relativeLuminance(theme.color.primary) > 0.35 ? '#ffffff' : '#111418',
    });
  }

  // Umbral bajo a proposito: un borde claro es una decision de diseno valida
  // (0.1:1 a 0.2:1 sobre fondo blanco es lo que usan casi todos los disenos).
  // Solo se avisa cuando el borde es literalmente invisible.
  const borderRatio = contrastRatio(theme.color.surface, theme.color.border);
  if (borderRatio < 1.08) {
    warnings.push({
      token: 'color.border',
      message: `El borde casi no se distingue del fondo (${borderRatio.toFixed(2)}:1)`,
      suggested: '#d0d5dd',
    });
  }

  return { ok: warnings.length === 0, warnings };
}

/** Contraste WCAG 2.1 entre dos colores. */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function relativeLuminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = hexToRgb(hex).map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function hexToRgb(hex: string): number[] {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean.slice(0, 6);
  const int = Number.parseInt(full, 16);
  return [(int >> 16) & 255, (int >> 8) & 255, int & 255];
}

/** Traduce el theme a custom properties CSS. */
export function themeToCssVars(theme: Theme): Record<string, string> {
  const c = theme.color;
  return {
    '--color-primary': c.primary,
    '--color-primary-contrast': c.primaryContrast,
    '--color-surface': c.surface,
    '--color-on-surface': c.onSurface,
    '--color-muted': c.muted,
    '--color-border': c.border,
    '--color-success': c.success,
    '--color-danger': c.danger,
    '--radius': `${theme.shape.radius}px`,
    '--border-width': `${theme.shape.borderWidth}px`,
    '--font-display': theme.font.display.family,
    '--font-body': theme.font.body.family,
    '--display-scale': String(theme.font.displayScale),
    '--motion-duration': `${theme.motion.enabled ? theme.motion.duration : 0}ms`,
    '--container-max':
      theme.layout.container === 'narrow'
        ? '48rem'
        : theme.layout.container === 'default'
          ? '72rem'
          : theme.layout.container === 'full'
            ? 'none'
            : '84rem',
  };
}

/**
 * `<style>` con las variables del tenant.
 *
 * Se inyecta inline en `<head>` y no en el bundle: cambiar el tema de un
 * cliente no requiere rebuild, y el CSS correcto llega en la primera
 * respuesta (nada de flash con el tema del tenant anterior).
 */
export function renderThemeStyle(vars: Record<string, string>, nonce?: string): string {
  const body = Object.entries(vars)
    .map(([key, value]) => `  ${key}: ${value};`)
    .join('\n');
  const nonceAttr = nonce ? ` nonce="${nonce}"` : '';
  return `<style${nonceAttr} id="df-theme">:root {\n${body}\n}</style>`;
}