import { relations, sql } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/**
 * Esquema Drizzle: vista tipada de las migraciones SQL.
 *
 * Las MIGRACIONES SQL (`packages/db/migrations/*.sql`) son la fuente de verdad.
 * Este archivo se completa de forma incremental junto con cada fase: Fase 1
 * cubre plataforma y facturacion; catalog, CRM, integraciones y ops se agregan
 * en las fases que los consumen.
 *
 * No se usa `drizzle-kit generate` justamente para que no intente dropear las
 * tablas que todavia no estan declaradas aca. El unico mecanismo de migracion
 * es `pnpm db:migrate`.
 */

/**
 * Estados y roles. En SQL son TEXT con CHECK, no ENUM: agregar un valor es un
 * ALTER TABLE ... DROP/ADD CHECK en vez de un type nuevo, y no rompe si alguna
 * fila quedo con el valor viejo.
 */
export const TENANT_STATUSES = ['trial', 'active', 'past_due', 'suspended', 'churned'] as const;
export const MEMBERSHIP_ROLES = ['owner', 'admin', 'sales'] as const;
export const USER_STATUSES = ['active', 'invited', 'disabled'] as const;
export const DOMAIN_STATUSES = ['pending', 'active', 'failed'] as const;
export const SUBSCRIPTION_STATUSES = ['trialing', 'active', 'past_due', 'canceled'] as const;
export const PAYMENT_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'refunded',
  'in_process',
] as const;

export type TenantStatus = (typeof TENANT_STATUSES)[number];
export type MembershipRole = (typeof MEMBERSHIP_ROLES)[number];
export type UserStatus = (typeof USER_STATUSES)[number];
export type DomainStatus = (typeof DOMAIN_STATUSES)[number];
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const plans = pgTable('plans', {
  id: uuid('id').primaryKey().defaultRandom(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  description: text('description'),
  priceMonthly: numeric('price_monthly', { precision: 12, scale: 2 }).notNull().default('0'),
  currency: text('currency').notNull().default('ARS'),
  limits: jsonb('limits').notNull().default(sql`'{}'::jsonb`),
  features: jsonb('features').notNull().default(sql`'{}'::jsonb`),
  isPublic: boolean('is_public').notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const tenants = pgTable(
  'tenants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    slug: text('slug').notNull().unique(),
    name: text('name').notNull(),
    legalName: text('legal_name'),
    taxId: text('tax_id'),
    phone: text('phone'),
    whatsapp: text('whatsapp'),
    email: text('email'),
    address: text('address'),
    city: text('city'),
    province: text('province'),
    geoLat: numeric('geo_lat', { precision: 9, scale: 6 }),
    geoLng: numeric('geo_lng', { precision: 9, scale: 6 }),
    timezone: text('timezone').notNull().default('America/Argentina/Buenos_Aires'),
    currency: text('currency').notNull().default('ARS'),
    status: text('status').notNull().default('trial'),
    planId: uuid('plan_id'),
    /** Design tokens del tenant -> CSS custom properties. Ver docs/arquitectura.md §6. */
    theme: jsonb('theme').notNull().default(sql`'{}'::jsonb`),
    themeVersion: integer('theme_version').notNull().default(1),
    settings: jsonb('settings').notNull().default(sql`'{}'::jsonb`),
    featureOverrides: jsonb('feature_overrides').notNull().default(sql`'{}'::jsonb`),
    onboardedAt: timestamp('onboarded_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => ({
    statusIdx: index('tenants_status_idx').on(table.status),
  }),
);

export const domains = pgTable(
  'domains',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    host: text('host').notNull().unique(),
    isPrimary: boolean('is_primary').notNull().default(false),
    status: text('status').notNull().default('pending'),
    verifyToken: text('verify_token'),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    onePrimaryPerTenant: uniqueIndex('domains_one_primary_per_tenant')
      .on(table.tenantId)
      .where(sql`is_primary`),
    activeHost: index('domains_active_host').on(table.host),
  }),
);

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    email: text('email').notNull().unique(),
    name: text('name').notNull(),
    passwordHash: text('password_hash').notNull(),
    avatarUrl: text('avatar_url'),
    phone: text('phone'),
    isPlatformAdmin: boolean('is_platform_admin').notNull().default(false),
    status: text('status').notNull().default('active'),
    emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    adminIdx: index('users_platform_admin_idx').on(table.isPlatformAdmin),
  }),
);

/**
 * El id es el SHA-256 (hex) del token de la cookie. El token plano viaja solo en
 * la respuesta y nunca se persiste.
 */
export const sessions = pgTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    userIdx: index('sessions_user').on(table.userId),
    expiryIdx: index('sessions_expiry').on(table.expiresAt),
  }),
);

export const memberships = pgTable(
  'memberships',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').notNull().default('sales'),
    status: text('status').notNull().default('active'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    tenantUser: uniqueIndex('memberships_tenant_id_user_id_key').on(table.tenantId, table.userId),
    userIdx: index('memberships_user').on(table.userId),
  }),
);

export const invitations = pgTable(
  'invitations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    role: text('role').notNull().default('sales'),
    token: text('token').notNull().unique(),
    invitedBy: uuid('invited_by').references(() => users.id, { onDelete: 'set null' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    pendingEmail: uniqueIndex('invitations_pending_email')
      .on(table.tenantId, table.email)
      .where(sql`accepted_at IS NULL`),
  }),
);

export const subscriptions = pgTable(
  'subscriptions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    planId: uuid('plan_id')
      .notNull()
      .references(() => plans.id, { onDelete: 'restrict' }),
    provider: text('provider').notNull().default('manual'),
    status: text('status').notNull().default('trialing'),
    providerPlanId: text('provider_plan_id'),
    providerPreapprovalId: text('provider_preapproval_id'),
    currentPeriodStart: timestamp('current_period_start', { withTimezone: true }),
    currentPeriodEnd: timestamp('current_period_end', { withTimezone: true }),
    cancelAtPeriodEnd: boolean('cancel_at_period_end').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    livePerTenant: uniqueIndex('subscriptions_one_live_per_tenant')
      .on(table.tenantId)
      .where(sql`status IN ('trialing','active','past_due')`),
  }),
);

export const payments = pgTable(
  'payments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    subscriptionId: uuid('subscription_id').references(() => subscriptions.id, {
      onDelete: 'set null',
    }),
    provider: text('provider').notNull().default('mercadopago'),
    providerPaymentId: text('provider_payment_id').unique(),
    amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
    currency: text('currency').notNull().default('ARS'),
    status: text('status').notNull(),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    raw: jsonb('raw').notNull().default(sql`'{}'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    tenantIdx: index('payments_tenant').on(table.tenantId, table.createdAt),
  }),
);

export const auditLog = pgTable(
  'audit_log',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'set null' }),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    entity: text('entity').notNull(),
    entityId: text('entity_id'),
    before: jsonb('before'),
    after: jsonb('after'),
    ip: text('ip'),
    userAgent: text('user_agent'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    tenantIdx: index('audit_log_tenant').on(table.tenantId, table.createdAt),
  }),
);

export const tenantsRelations = relations(tenants, ({ one, many }) => ({
  plan: one(plans, { fields: [tenants.planId], references: [plans.id] }),
  domains: many(domains),
  memberships: many(memberships),
  subscriptions: many(subscriptions),
}));

export const membershipsRelations = relations(memberships, ({ one }) => ({
  tenant: one(tenants, { fields: [memberships.tenantId], references: [tenants.id] }),
  user: one(users, { fields: [memberships.userId], references: [users.id] }),
}));

export const sessionsRelations = relations(sessions, ({ one }) => ({
  user: one(users, { fields: [sessions.userId], references: [users.id] }),
  tenant: one(tenants, { fields: [sessions.tenantId], references: [tenants.id] }),
}));

export const domainsRelations = relations(domains, ({ one }) => ({
  tenant: one(tenants, { fields: [domains.tenantId], references: [tenants.id] }),
}));

export type Tenant = typeof tenants.$inferSelect;
export type NewTenant = typeof tenants.$inferInsert;
export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type Session = typeof sessions.$inferSelect;
export type Membership = typeof memberships.$inferSelect;
export type Domain = typeof domains.$inferSelect;
export type Plan = typeof plans.$inferSelect;