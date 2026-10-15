/**
 * Logica del seed, separada del entrypoint para poder correrla tanto desde
 * `pnpm db:seed` como desde `pnpm db:embedded -- --seed`.
 */
import { withPlatform } from '@dealerflow/db';
import { hashPassword } from '@dealerflow/core';

const DEV_PASSWORD = process.env['SEED_PASSWORD'] ?? 'dealerflow-dev-2026';
const PLATFORM_PASSWORD = process.env['SEED_PLATFORM_PASSWORD'] ?? 'plataforma-dev-2026';

interface PlanSeed {
  code: string;
  name: string;
  description: string;
  priceMonthly: number;
  sortOrder: number;
  limits: Record<string, number>;
  features: Record<string, boolean>;
}

const PLANS: PlanSeed[] = [
  {
    code: 'trial',
    name: 'Prueba',
    description: '30 dias para probar el panel',
    priceMonthly: 0,
    sortOrder: 0,
    limits: {
      vehicles: 15,
      users: 1,
      custom_domains: 0,
      ml_listings: 0,
      ig_posts_month: 0,
      leads_month: 50,
    },
    features: { ml_sync: false, ig_publish: false, crm: true, analytics: false },
  },
  {
    code: 'starter',
    name: 'Starter',
    description: 'Para concesionarias chicas',
    priceMonthly: 45000,
    sortOrder: 1,
    limits: {
      vehicles: 60,
      users: 3,
      custom_domains: 0,
      ml_listings: 200,
      ig_posts_month: 10,
      leads_month: 300,
    },
    features: { ml_sync: true, ig_publish: false, crm: true, analytics: true },
  },
  {
    code: 'pro',
    name: 'Pro',
    description: 'Para concesionarias con volumen',
    priceMonthly: 95000,
    sortOrder: 2,
    limits: {
      vehicles: 300,
      users: 10,
      custom_domains: 1,
      ml_listings: 2000,
      ig_posts_month: 60,
      leads_month: 2000,
    },
    features: { ml_sync: true, ig_publish: true, crm: true, analytics: true },
  },
  {
    code: 'agency',
    name: 'Agencia',
    description: 'Multi-sucursal',
    priceMonthly: 0,
    sortOrder: 3,
    limits: {
      vehicles: 2000,
      users: 50,
      custom_domains: 10,
      ml_listings: 20000,
      ig_posts_month: 500,
      leads_month: 20000,
    },
    features: { ml_sync: true, ig_publish: true, crm: true, analytics: true },
  },
];

const STAGES = [
  ['Nuevo', '#3b82f6', false, false],
  ['Contactado', '#f59e0b', false, false],
  ['Visita agendada', '#8b5cf6', false, false],
  ['Cotizado', '#06b6d4', false, false],
  ['Vendido', '#22c55e', true, false],
  ['Perdido', '#94a3b8', false, true],
] as const;

const TENANTS = [
  {
    slug: 'autosdemo',
    name: 'Autos Demo SA',
    legalName: 'Autos Demo S.A.',
    taxId: '30123456789',
    city: 'CABA',
    province: 'Buenos Aires',
    phone: '+54 11 4000-1000',
    whatsapp: '5491140001000',
    email: 'contacto@autosdemo.com.ar',
    plan: 'pro',
    primary: '#c8102e',
    users: [
      { email: 'admin@autosdemo.com.ar', name: 'Ana Owner', role: 'owner' },
      { email: 'vendedor@autosdemo.com.ar', name: 'Bruno Vendedor', role: 'sales' },
    ],
  },
  {
    slug: 'motorsur',
    name: 'Motor Sur',
    legalName: 'Motor Sur S.R.L.',
    taxId: '30765432109',
    city: 'Rosario',
    province: 'Santa Fe',
    phone: '+54 341 400-2000',
    whatsapp: '543414002000',
    email: 'hola@motorsur.com.ar',
    plan: 'starter',
    primary: '#0f766e',
    users: [{ email: 'admin@motorsur.com.ar', name: 'Carla Admin', role: 'admin' }],
  },
] as const;

function theme(primary: string): Record<string, unknown> {
  return {
    color: {
      primary,
      primaryContrast: '#ffffff',
      surface: '#ffffff',
      onSurface: '#111418',
      muted: '#5b6472',
      border: '#e6e8ec',
    },
    font: { display: { family: 'Archivo Black' }, body: { family: 'Inter' } },
    shape: { radius: 10 },
  };
}

export async function seed(): Promise<void> {
  const reserved = process.env['RESERVED_DOMAIN'] ?? 'dealerflow.localhost:3000';
  console.log('→ Seed de DealerFlow\n');

  const summary = await withPlatform(async (tx) => {
    const planIds = new Map<string, string>();

    for (const plan of PLANS) {
      const res = await tx.query<{ id: string }>(
        `INSERT INTO plans (code, name, description, price_monthly, currency,
                            limits, features, sort_order)
         VALUES ($1,$2,$3,$4,'ARS',$5,$6,$7)
         ON CONFLICT (code) DO UPDATE
            SET name = EXCLUDED.name,
                price_monthly = EXCLUDED.price_monthly,
                limits = EXCLUDED.limits,
                features = EXCLUDED.features
         RETURNING id`,
        [
          plan.code,
          plan.name,
          plan.description,
          plan.priceMonthly,
          JSON.stringify(plan.limits),
          JSON.stringify(plan.features),
          plan.sortOrder,
        ],
      );
      const id = res.rows[0]?.id;
      if (id) planIds.set(plan.code, id);
    }
    console.log(`  ✓ ${PLANS.length} planes`);

    const adminEmail = 'admin@dealerflow.app';
    const existingAdmin = await tx.query<{ id: string }>(
      'SELECT id FROM users WHERE email = $1',
      [adminEmail],
    );
    if (!existingAdmin.rows[0]) {
      await tx.query(
        `INSERT INTO users (email, name, password_hash, is_platform_admin, email_verified_at)
         VALUES ($1,'Platform Admin',$2,true, now())`,
        [adminEmail, await hashPassword(PLATFORM_PASSWORD)],
      );
      console.log(`  ✓ platform admin ${adminEmail}`);
    } else {
      console.log('  · platform admin ya existe');
    }

    const created: string[] = [];

    for (const spec of TENANTS) {
      const existing = await tx.query<{ id: string }>(
        'SELECT id FROM tenants WHERE slug = $1',
        [spec.slug],
      );
      let tenantId = existing.rows[0]?.id;

      if (!tenantId) {
        const res = await tx.query<{ id: string }>(
          `INSERT INTO tenants (slug, name, legal_name, tax_id, phone, whatsapp, email,
                                city, province, status, plan_id, theme, onboarded_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'active',$10,$11, now())
           RETURNING id`,
          [
            spec.slug,
            spec.name,
            spec.legalName,
            spec.taxId,
            spec.phone,
            spec.whatsapp,
            spec.email,
            spec.city,
            spec.province,
            planIds.get(spec.plan) ?? null,
            JSON.stringify(theme(spec.primary)),
          ],
        );
        tenantId = res.rows[0]?.id;

        await tx.query(
          `INSERT INTO domains (tenant_id, host, is_primary, status)
           VALUES ($1,$2,true,'active')
           ON CONFLICT (host) DO NOTHING`,
          [tenantId, `${spec.slug}.${reserved}`],
        );

        for (const [index, stage] of STAGES.entries()) {
          await tx.query(
            `INSERT INTO lead_stages (tenant_id, name, position, color, is_won, is_lost)
             VALUES ($1,$2,$3,$4,$5,$6)`,
            [tenantId, stage[0], index, stage[1], stage[2], stage[3]],
          );
        }
        created.push(spec.slug);
        console.log(`  ✓ tenant ${spec.slug} (plan ${spec.plan})`);
      } else {
        console.log(`  · tenant ${spec.slug} ya existe`);
      }

      if (!tenantId) continue;

      for (const specUser of spec.users) {
        const found = await tx.query<{ id: string }>(
          'SELECT id FROM users WHERE email = $1',
          [specUser.email],
        );
        let userId = found.rows[0]?.id;

        if (!userId) {
          const res = await tx.query<{ id: string }>(
            `INSERT INTO users (email, name, password_hash, email_verified_at)
             VALUES ($1,$2,$3, now()) RETURNING id`,
            [specUser.email, specUser.name, await hashPassword(DEV_PASSWORD)],
          );
          userId = res.rows[0]?.id;
        }
        if (!userId) continue;

        await tx.query(
          `INSERT INTO memberships (tenant_id, user_id, role, status)
           VALUES ($1,$2,$3,'active')
           ON CONFLICT (tenant_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
          [tenantId, userId, specUser.role],
        );
      }
    }

    return created;
  });

  console.log('\n✓ Seed listo.\n');
  console.log(`  Panel de plataforma    ${process.env['APP_URL'] ?? 'http://localhost:3000'}`);
  console.log(`    admin@dealerflow.app / ${PLATFORM_PASSWORD}\n`);
  console.log('  Concesionarias:');
  for (const spec of TENANTS) {
    const mark = summary.includes(spec.slug) ? '  (nueva)' : '';
    console.log(`    http://${spec.slug}.${reserved}`);
    console.log(`      ${spec.users[0]?.email} / ${DEV_PASSWORD}${mark}`);
  }
  console.log('');
}