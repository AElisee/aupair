# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

AuPair A.EU — Première plateforme mondiale dédiée aux au pairs africains. Mise en relation de jeunes africains avec des familles d'accueil en Europe et en Amérique.

## Stack

- **Framework**: Next.js 16.1.6 (App Router) + React 19, TypeScript strict
- **UI**: Tailwind CSS 4 + Radix UI primitives + Lucide React icons
- **ORM**: Prisma 7 + `@prisma/adapter-pg`
- **Database**: PostgreSQL (Supabase in prod)
- **Auth**: NextAuth.js v5 (beta) — Google + Facebook OAuth + credentials, JWT strategy
- **Hosting**: Vercel

Not yet integrated: Supabase Realtime (messaging), Supabase Storage (photo uploads). Three payment aggregators are integrated and admin-configurable — FedaPay, GeniusPay and SasPay — with one active at a time, see below.

## Commands

```bash
npm run dev          # Start dev server
npm run build        # Production build
npm run lint         # ESLint
npx prisma generate  # Regenerate client after schema changes
npx prisma db push   # Apply schema to database (no migration file)
npx prisma studio    # GUI for database
npm run db:seed      # Create/update the admin account from ADMIN_* env vars
```

`@playwright/test` is a devDependency but no `playwright.config.ts` or test files exist yet — E2E testing is not set up.

`postinstall` runs `prisma generate` automatically on `npm install`. `predev` runs `prisma/seed.ts` automatically before `npm run dev`, which upserts an `ADMIN` user from `ADMIN_EMAIL` / `ADMIN_PASSWORD` / `ADMIN_NAME` (no-op if `ADMIN_EMAIL`/`ADMIN_PASSWORD` are unset).

## Critical: Prisma 7 differences from v5/v6

- `schema.prisma` has **no `url`** in the datasource block — the URL lives in `prisma.config.ts`
- Import the client from `@/generated/prisma/client`, **not** `@prisma/client`
- The `PrismaPg` adapter must be passed on instantiation: see `src/lib/prisma.ts` for the singleton pattern
- Client output directory: `src/generated/prisma/` (set in schema generator block)

## Critical: Next.js App Router `"use client"` + metadata

- Pages that pass React components (e.g. Lucide icons) to Client Components via props **must** declare `"use client"`
- Pages with `"use client"` **cannot** export `metadata` — split into a Server Component wrapper for metadata + a Client Component for the interactive page

## Authentication architecture

`src/lib/auth.ts` exports `{ handlers, auth, signIn, signOut }` from NextAuth.

The session JWT is extended with `id` and `role` fields. Type augmentations are in `src/types/next-auth.d.ts`.

Existing API routes:
- `POST /api/auth/register` — creates User + AuPairProfile or FamilyProfile in a single nested Prisma write. Profile fields not collected at registration are filled later in the dashboard. The signup form sends `multipart/form-data` (`languages` as JSON); au pairs and families **must** attach an identity document (`idDocument`, JPG/PNG/PDF, 4 MB max — Vercel caps request bodies at 4.5 MB, so one file per request; rules in `src/lib/id-documents.ts`), uploaded to the **private** Supabase `id-documents` bucket after the user is created (`uploadIdDocuments()` in `src/lib/id-documents.server.ts`, shared with `/api/profile/id-document`) and stored as a bucket path on the profile's `idDocumentUrls` (older rows hold a public URL; both handled) and only ever sent to clients through `idDocumentLinks()` = `/api/id-documents/<path>`, which checks owner / admin `users.view`|`moderation.view` then redirects to a 60 s signed URL — if the upload fails the user is deleted. Shown in the admin profile page for both roles. On success, `sendSignupEmails()` (`src/lib/signup-emails.ts`, awaited before the response — `after()` never ran on Vercel — never throws) sends `accountCreatedEmailHtml` to the user (account pending validation within 24–48h, no-reply) and `newSignupAdminEmailHtml` to `SUPPORT_EMAIL` (`support@aupairaeu.com`, `src/lib/constants.ts`) with a link to `/admin/profil/[userId]`. Labels carry no `*` in the dictionaries: required fields render `<RequiredMark />` (red asterisk, `src/components/ui/required-mark.tsx`). Every field is re-validated server-side by `validateSignup()` (`src/lib/signup-validation.server.ts`: country in the active `Country` list, languages in `AppSettings.languages`, gender, real `YYYY-MM-DD` date ≥ 18 y, length caps; shared limits in `src/lib/signup-rules.ts`, also used by the form). Multipart only; the ID document's magic bytes are checked (`validateIdDocumentServer()`) before the user is created.
- `/api/auth/[...nextauth]` — NextAuth handler

Auth pages: `signIn` → `/connexion`, `error` → `/connexion`.

OAuth (Google/Facebook, buttons on `/connexion`): a first sign-in creates the `User` only (no business profile, no `events.createUser`). Until the required sign-up fields are filled, `needsOnboarding()` (`src/lib/onboarding.ts`: non-admin with no profile, or a profile missing a field from `getMissingProfileFields()` — also covers the old Google accounts created with an empty au pair profile) is true: the `jwt` callback stores it as `token.onboarding` / `session.user.onboarding`, `proxy.ts` redirects `/dashboard/*` and `/connexion` to `/inscription/completer` (and that page away when not needed), `DashboardLayout` does the same client-side. That page (role choice + names + the same `AuPairProfileFields` / `FamilyProfileFields` as `/inscription`, `src/components/auth/SignupProfileFields.tsx`) posts to `/api/auth/complete-profile` (GET prefill / POST multipart, same server validators; identity document required for both roles unless the existing profile of that role already has one, uploaded before any write): no profile or role switch → new `PENDING` profile + signup emails, then the client signs out and lands on the public `/inscription/confirmation?role=` (`SignupDoneScreen`, shared with `/inscription`), like a form sign-up — the `jwt` callback also ends any session whose profile is `PENDING` once onboarding is done; same-role existing profile → completed, status kept, support notified (`completedExisting`), `update()` then full navigation to the dashboard. Never deletes the user. `signIn` callback: Google requires `email_verified` (accounts are linked by email via `allowDangerousEmailAccountLinking`); refuses admins (password only), inactive and `REJECTED` accounts, and `PENDING` ones unless they still need onboarding (→ `/connexion?error=oauth_not_allowed|account_rejected|pending_validation`). Incomplete au pair profiles are never shown to families (`COMPLETE_AU_PAIR_WHERE`). Credentials login normalizes email via `.trim().toLowerCase()` (matches `prisma/seed.ts`).

Moderation: `validate` (in `/api/admin/moderation` and `/api/admin/users`) is refused with `400 INCOMPLETE_PROFILE_ERROR` if the profile misses a required sign-up field (`getProfileMissingFields()` in `src/lib/admin.ts`, rules in `getMissingProfileFields()`).

## Routing & access control

`src/proxy.ts` is the Next.js 16 middleware (replaces `middleware.ts`), matched on `/dashboard/:path*`, `/admin/:path*`, `/connexion`. It decodes the NextAuth JWT via `getToken({ secret: process.env.AUTH_SECRET })` (Edge-compatible, no DB call):

- `AUTH_REQUIRED = ["/dashboard"]` — redirects to `/connexion?callbackUrl=...` if not authenticated
- `ADMIN_ONLY = ["/admin"]` — non-admins are silently redirected to their role's dashboard (no 403, avoids route enumeration)
- `GUEST_ONLY = ["/connexion"]` — authenticated users are redirected away to their dashboard

`src/lib/safe-redirect.ts` provides `getSafeCallbackUrl`, `getDefaultRedirectForRole` (role → `/admin` | `/dashboard/au-pair` | `/dashboard/famille` | `/`), and `resolvePostLoginRedirect`, all OWASP-hardened against open-redirect payloads. Used by both `proxy.ts` and the Navbar/login flow.

## API route patterns

- `/api/dashboard/{au-pair|famille}` (GET) — aggregates data for the dashboard home (profile completion %, stats, etc.) from the session user.
- `/api/profile/{au-pair|famille}` (GET/PUT) — full profile read/update. GET shapes the Prisma row into form-friendly fields (dates → `YYYY-MM-DD` strings, phone numbers split into country code + number via `splitPhone()`/`PHONE_COUNTRY_CODES`). PUT does the inverse and persists with `prisma.<model>.update()`.

All of these call `auth()` first and return `401` if `!session?.user?.id`.

## Admin back-office

`/admin/*` pages (`AdminLayout`, sidebar nav: Dashboard, Utilisateurs, Modération, Signalements, Paiements, Pays, Blog, FAQ, Avis, Tickets) are backed by `/api/admin/*` routes, all gated by `requireAdminSession()` (`src/lib/admin.ts`) which returns `null` (→ `403`) unless `session.user.role === "ADMIN"`:

- `/api/admin/dashboard` (GET) — KPIs (`totalUsers`, `signups30d`, `revenue30d`, `activeSubscriptions`, `pendingProfiles`), recent users, recent payments
- `/api/admin/users` (GET/PATCH) — combined AuPair + Family list of **validated** accounts only (`VALIDATED_PROFILE_WHERE`, `src/lib/profile-status.ts`; pending / rejected / deleted-before-validation live in `/admin/moderation`); PATCH applies `action: "validate" | "hide" | "unhide" | "suspend" | "delete"` via `setProfileStatus()`
- `/api/admin/users/email` (GET `?userId=` / POST) — free-form email to a user from `/admin/utilisateurs` (`SendEmailDialog`: new message + history tabs). Recipient address read from the DB; every attempt (sent or failed) is logged in `AdminEmail` (`admin_emails`, recipient email/name copied so the log survives a purge)
- `/api/admin/moderation` (GET/PATCH) — `PENDING` profiles, newest first; `?view=refused` → `REFUSED_PROFILE_WHERE` (`REJECTED`, or never validated — `validatedAt` null — and `SUSPENDED`/`DELETED`), with the latest decision (date, admin, reason) read from the activity log. PATCH applies `action: "validate" | "reject" | "delete" | "restore"` (→ `ACTIVE` / `REJECTED` / `DELETED` / back to `PENDING` via `restoreProfile`) with an optional `reason`. A first validation (pending or refused profile) re-enables `User.isActive` and sends the validation email (`setProfileStatus`). Validate sends the existing validation email (`setProfileStatus`); reject/delete email the user via `sendModerationDecisionEmail()` (`src/lib/moderation-emails.ts`, templates `accountRejectedEmailHtml` / `accountDeletedEmailHtml`, reason included), response carries `emailSent`. `/admin/moderation` has two tabs — « En attente » (sign-up date + time) and « Rejetées / supprimées » (validate / move back to pending); reject/delete open a `ConfirmDialog` (`showIcon={false} wide`) with the name and the reason field
- `/api/admin/reports` (GET / PATCH `resolve|reopen`) + `/count` (sidebar badge) — member reports at `/admin/signalements` (own module `reports.view` / `reports.resolve`, log actions `reports.resolve|reopen`; old `moderation.report` kept for history). Members still file reports via `POST /api/reports`. Clicking a row opens the reported profile; its ⋯ menu offers reported / reporter profile + resolve / reopen. Table helpers shared with users and moderation: `src/components/admin/AdminTable.tsx`
- `/api/admin/profile/[userId]` (GET, `?role=AU_PAIR|FAMILLE`) — full profile detail, rendered by `src/app/admin/profil/[userId]/page.tsx` (full-page view, opened in a new tab by clicking a row (or « Voir profil » in its ⋯ menu) in `/admin/utilisateurs` and `/admin/moderation` — row actions are a `RowActionsMenu` (icon + text items) and rows use `clickableRowProps` / `openAdminProfile`, all in `src/components/admin/AdminTable.tsx`; header with status actions via `PATCH /api/admin/users`, KPI row — completion, views, latest subscription / kids, validation — and a two-column layout). Profile completion fields live in `src/lib/profile-completion.ts`, shared with `/api/dashboard/*`
- `/api/admin/countries` (GET/POST/PATCH/DELETE) — CRUD for the `Country` table, used by `/admin/pays`
- `/api/admin/testimonials` (GET/PATCH `isPublished`/DELETE) + `/count` (sidebar badge) — moderation of visitor reviews at `/admin/avis`. Reviews are submitted by anyone via `POST /api/testimonials` (rate-limited 3/day/IP, saved with `isPublished: false`) from the form on `/temoignages`; only published ones are shown (`getPublishedTestimonials()` in `src/lib/testimonials.ts`, client-safe constants/types in `testimonials-shared.ts`) on the home `TestimonialsSection` (3 latest) and `/temoignages` (all). There are no hardcoded testimonials anymore.

- `/api/admin/documents` (GET/POST/PATCH/DELETE) — CRUD for `LegalDocument` (CGU, privacy policy, …; FR/EN content stored as **HTML**), used by `/admin/parametres/documents`, which edits it with a Tiptap WYSIWYG editor (`src/components/admin/RichTextEditor.tsx`). HTML is sanitized server-side with `sanitize-html` (`sanitizeDocumentHtml()` in `src/lib/legal-documents.server.ts`, strict allowlist matching the editor's output) both on save and on public render. Older docs saved as a Markdown subset are detected (`isLegacyMarkdown`) and converted on the fly by `toDocumentHtml()` (`src/lib/legal-documents.ts`). Published docs are rendered publicly at `/cgu`, `/cgv`, `/confidentialite`, `/securite`, `/cookies`, `/mentions-legales` (dedicated slugs in `DEDICATED_DOCUMENT_PATHS`; `/documents/<dedicated slug>` redirects there) or `/documents/[slug]`, via `LegalDocumentView` (`src/components/legal/`), styled by the `.legal-content` CSS class in `globals.css` (shared with the editor). Missing/unpublished → 404, except `/mentions-legales` which falls back to `DEFAULT_LEGAL_NOTICE` (`src/content/mentions-legales.ts`, publisher BODOU SERVICES).

- `/admin/parametres/reseaux-sociaux` — footer social links (Instagram, TikTok, Facebook): `AppSettings.{instagram,tiktok,facebook}Url` (http(s) URL or null) + `…Enabled` toggles, saved via `/api/admin/constants`. Public `GET /api/constants` returns `socialLinks` (null when disabled or empty); `Footer` only renders icons with a link. TikTok icon is `src/components/icons/TiktokIcon.tsx` (not in Lucide).

### Admin roles & permissions

`/admin/equipe` (nav « Équipe », Superadmin only) has a view switcher (pill segmented control): **Rôles** (grid of `RoleCard`s — coverage ring, one segment per module, member avatars — plus a « Créer un rôle » card; clicking opens `RoleDrawer`, a right-hand slide-over / full screen on mobile with the role name, search and a module accordion: one switch per module + action pills), **Comparatif** (`PermissionMatrix`, read-only modules × actions × roles) and **Administrateurs** (grid of `AdminCard`s with a ⋯ menu: edit, suspend/reactivate, remove; « Nouvel administrateur » opens `AdminFormDialog`). Components in `src/components/admin/team/` (`module-icons.ts` holds `MODULE_ICONS`, also used by `/admin/journal`).

- No business role is hard-coded: the only predefined role is the system role **Superadmin** (slug `super-admin`, every right, read-only, created by the seed / `ensureSuperAdminRole()`). The Superadmin creates and names every other role.
- Catalogue in `src/lib/admin-permissions.ts` (client-safe): `ADMIN_MODULES` = one module per admin page, each with its actions; a permission is `module.action` (e.g. `users.delete`, `moderation.validate`, `payments.export`). Any action implies `module.view` (`togglePermission` / `toggleModule` / `normalizePermissions`). `team.manage` (team & roles) is never grantable: only the system role (or a legacy ADMIN without role) has it. `PAGE_PERMISSIONS` / `canAccessAdminPath` map pages to `*.view`. To add a module/action: extend `ADMIN_MODULES`, the `adminTeam.modules`/`actions` i18n, `MODULE_ICONS` (`RoleEditor.tsx`) and the route checks.
- DB: `AdminRole` (`admin_roles`, `name` unique, `permissions String[]`, `slug`, `isSystem`; `description`/`color` columns unused) + `User.adminRoleId`, `User.isAdminOwner` (the seeded `ADMIN_EMAIL` account: cannot be demoted/suspended/removed), `User.lastLoginAt`.
- Session: the `jwt` callback re-reads role + permissions from the DB on every request (`token.perms` → `session.user.permissions`), so changes apply immediately to APIs.
- APIs: `requireAdminSession(anyOf?)`; every `/api/admin/*` route checks its permission per HTTP method (GET → `.view`, POST → `.create`, PATCH/PUT → `.update`, DELETE → `.delete`, plus specific actions: `moderation.validate`, `reports.resolve`, `testimonials.publish`, `tickets.reply`, `payments.export`, `settings.update`). `PATCH /api/admin/users` checks per action (validate → `moderation.validate`, hide/unhide/suspend → `users.suspend`, delete/restore/purge → `users.delete`); `/api/admin/dashboard` returns `recentPayments: null` without `payments.view`.
- UI: `AdminLayout` loads `GET /api/admin/me` (module store in `src/components/admin/AdminPermissionsContext.tsx`, not a React Context, because pages render `AdminLayout` themselves), hides nav items/badges, shows « Accès restreint » on forbidden pages and redirects `/admin` to the first allowed page. Pages hide buttons with `useAdminCan()` (done for users, payments export, admin profile).
- Team APIs (`team.manage`): `/api/admin/team` (GET / POST create / PATCH `update|suspend|reactivate` / DELETE) and `/api/admin/roles` (POST/PATCH/DELETE; system role read-only, a role with users cannot be deleted). Server helpers in `src/lib/admin-team.server.ts`. The Superadmin sets the new admin's password in the creation form (min `ADMIN_PASSWORD_MIN_LENGTH` = 8, « Générer » button; no invitation email) and can set a new one when editing (sets `passwordChangedAt`, which signs the admin out); not for the owner or oneself (« Mon compte »). Status: ACTIVE, or SUSPENDED = `isActive: false`. Nobody can change their own role, suspend or remove themselves.

### Admin activity log

`/admin/journal` (nav « Journal d'activité », permission `logs.view`) lists every admin action, newest first, grouped by day, with KPIs (today, 7 days, active admins) and filters (module, admin, date range via `DateField`, search on target/admin), paginated (`ADMIN_LOG_PAGE_SIZE` = 30) via `GET /api/admin/activity`.

- Table `AdminActivityLog` (`admin_activity_logs`): admin id + name/email copied, `action` (`module.verb`), `module`, `targetType`/`targetId`/`targetLabel` (copied so history survives deletions), `details` (Json), `ip`.
- Write with `logAdminActivity(session, { action, targetType, targetId, targetLabel, details }, req)` (`src/lib/admin-activity.ts`, awaited, never throws) right after the change succeeds; `getUserLabel(userId)` reads a user's label (before a purge). Action codes are listed in `ADMIN_LOG_ACTIONS` (`src/lib/admin-activity-shared.ts`, client-safe) with sentences in `adminLogs.actions` (i18n). Logged: admin credentials sign-in, users / moderation / reports actions, user emails, payments CSV export, countries / blog / FAQ / testimonials / tickets / legal documents CRUD, settings (`details.fields` = **names** of changed fields only, never values or secrets), home image, team and role changes (role update logs added/removed rights). New mutating admin route → add an action code + its i18n sentence + the `logAdminActivity` call. Retention: 12 months — daily Vercel cron `GET /api/cron/purge-activity-logs` (03:30 UTC, `vercel.json`, requires `Authorization: Bearer ${CRON_SECRET}`) calls `purgeOldAdminActivity()` (`ADMIN_LOG_RETENTION_MONTHS`).

`setProfileStatus(userId, role, status, admin, baseUrl?, reason?)` (`src/lib/admin.ts`) sets `validatedAt`/`validatedBy` when transitioning a profile to `ACTIVE`. On `SUSPENDED` / `DELETED` / `REJECTED` it stores `statusChangedAt` (date + time), `statusChangedById`, `statusChangedBy` (admin name copied) and `statusReason` on the profile; `ACTIVE` and `restoreProfile` clear them (history stays in the activity log as `details.reason`). A reason is **mandatory** (`isValidStatusReason`, min 3 chars, `src/lib/status-reason.ts`) for `suspend` / `delete` in `PATCH /api/admin/users` and `delete` in `PATCH /api/admin/moderation` (optional for `reject`) — 400 otherwise. UI: `StatusReasonDialog` + `StatusChangeInfo` (`src/components/admin/StatusReasonDialog.tsx`), used by `/admin/utilisateurs` (suspend / reactivate / trash buttons, info under the status badge), `/admin/profil/[userId]` (suspend dialog + red banner) and the moderation refused tab (read from the profile, falling back to the activity log for older decisions).

The `/admin` dashboard fetches both `/api/admin/dashboard` and `/api/admin/analytics` (ring KPIs, sign-ups area chart, validation gauge, top countries, unique-visitors radial chart — shadcn charts, brand palette orange `#E87722` / blue `#3A5BA8` / green `#3FA45B` from the logo, plus teal `#2A9D8F` / indigo `#5B63C9`; cards take a light brand-tinted gradient via `Panel tint`); `/admin/analytics` now redirects to `/admin`. Admin icons are Lucide at `size={20} strokeWidth={1.25}`. Shared back-office building blocks live in `src/components/admin/AdminUI.tsx` (palette constants, `ICON`, `PAGE_TITLE` h1 class, `Panel`, `PanelHeader`, `IconChip`, ring `KpiCard` / `KpiGrid`) — the dashboard, `/admin/paiements`, `/admin/utilisateurs`, `/admin/moderation`, `/admin/tickets` and `/admin/parametres/constantes` use them (the latter with the shared `src/components/admin/EditableList.tsx`, `chips` or `rows` variant). Admin typography: h1 `PAGE_TITLE` (font-medium), section titles `text-[15px] font-medium`, nothing heavier than `font-medium` except KPI values (`font-semibold`). `/admin/paiements` lists each payment's expiration date (`Subscription.expiresAt`, 30 days from payment). It also shows the monthly revenue chart (`src/components/admin/RevenueChart.tsx`, data from `revenue` in `GET /api/admin/payments`, built by `buildRevenueByMonth()` in `src/lib/admin-revenue.ts`).

Visitors: `VisitTracker` (`src/components/layout/`, mounted in `PublicLayoutWrapper`, skipped on `/admin`) keeps a random UUID in `localStorage` and posts it at most once a day to `POST /api/visits` (rate-limited 50/day/IP), which stores one `SiteVisit` row per visitor and UTC day (`site_visits`, unique on `visitorId + day`). `getVisitorStats()` (`src/lib/site-visits.ts`) returns unique visitors today / 7 d / 30 d / previous 30 d / all time, exposed as `visitors` by `/api/admin/analytics`. `SiteVisit.withAccount` is set server-side from the session (never from the client): the tracker posts again the same day once the visitor signs in, and the API upgrades the row. `/admin/visiteurs` (nav « Visiteurs », permission `dashboard.view`, linked from the dashboard visitors panel) draws unique visitors per day / week (Monday-first, UTC) / month as a stacked shadcn area chart « Avec compte » / « Sans compte » (a visitor signed in at least once in the period counts as « avec compte ») plus a non-stacked green line « Nouvelles inscriptions » (AU_PAIR + FAMILLE `User.createdAt` per period, `signups` on each point), with range KPIs and a per-period table, via `GET /api/admin/visitors?granularity=&count=` (`getVisitorSeries()`; allowed ranges in `VISITOR_RANGES`, `src/lib/site-visits-shared.ts`, client-safe).

## Internationalization

`src/contexts/LanguageContext.tsx` provides `LanguageProvider` + `useLang()` returning `{ lang, setLang, t }`, where `t(fr, en)` returns the string for the current language (`"fr" | "en"`, persisted to `localStorage` under `aupair-lang`, defaults to `"fr"`; read via `useSyncExternalStore` so SSR always renders FR without hydration mismatch). Wrapped around the app (alongside `SessionProvider`) in `PublicLayoutWrapper`. There is no `next-intl`-based routing despite it being a dependency.

The whole UI (public site, auth pages, au pair/family dashboards, admin back-office) takes **all** its text from `src/i18n/`, never hardcoded strings. Use `useI18n()` (`src/i18n/index.ts`) in client components; it returns `{ t, tValue, tList, tError, relativeDate, locale, lang, setLang }`.

- Dictionaries, each entry `{ fr, en }` side by side (functions for interpolated strings, arrays of objects for lists like steps/FAQ — their order matches icon arrays in the components): `site.ts` (public pages, navbar, footer, 404), `auth.ts` (login, signup, password pages), `dashboard.ts` (au pair/family spaces), `admin.ts` (back-office). They're merged into one `t`; `satisfies Dictionary` makes a missing language a type error and `_NoDuplicateSections` rejects two files declaring the same top-level section.
- `src/i18n/values.ts` — display-only EN labels for French values stored in the DB (countries, languages, education levels, durations, report reasons, subscription features, gender) and for French API error messages (`tError`). Unknown values fall through unchanged. Values stay stored in French.
- Blog articles (bilingual) live in `src/content/blog-articles.ts`, shared by `/blog`, `/blog/[slug]` and the home `BlogPreview`. The DB `BlogPost` / `FaqItem` tables (edited in `/admin/blog`, `/admin/faq`) are **not** displayed publicly yet; `/faq` content is in `site.ts`.
- Server pages that need `metadata` or DB data stay server components and render a client `*Content.tsx` / `*View.tsx` for the text. Page `metadata` (SEO title/description) stays French since the server doesn't know the visitor's language.
- APIs return raw values (ISO dates, enum keys, numbers) and the client formats them per language (e.g. `/api/admin/dashboard`, `/api/admin/analytics` months as `YYYY-MM`).
- `LanguageToggle` (`src/components/layout/`) shows FR/GB flag buttons (images via `CountryFlag`, emoji flags don't render on Windows); used in the Navbar, dashboard sidebar + mobile header, admin top bar and pending-validation screen.
- Sidebar nav for both dashboard roles is defined once in `src/components/layout/dashboard-nav.ts`; `DashboardLayout` takes only `role`. It mirrors the admin charte: breadcrumb in the top bar (hidden below `sm`), avatar dropdown (Mon profil / Se déconnecter), a sidebar "Au pair premium" link (instead of sign-out) when the au pair's subscription is active, and a warm soft background (`SPACE_BACKGROUND`, distinct from the admin's blue one). Pages open with `PageHeader` (`src/components/dashboard/`, admin `PAGE_TITLE` + `Separator`); same weights as admin (nothing heavier than `font-medium` except values). Dashboard greeting is Bonjour/Bonsoir from the device hour (`useIsEvening`). Admin table pagination is the shared `src/components/admin/Pagination.tsx`.
- Messaging (`/dashboard/{au-pair|famille}/messages`) is `MessagesPanel` (`src/components/messages/`, takes `role`, renders its own `PageHeader`): `ConversationList` (search + Toutes/Non lues filter), `MessageThread` (shadcn `Message` + `Bubble` from `src/components/ui/`, sticky day separators, read ticks), `MessageComposer`, `ReportDialog`. No realtime yet: the open thread polls every 5 s and the list every 10 s while the tab is visible.
- Notifications are stored in French; `NotificationsPanel` regenerates known types (`PROFILE_VIEW`, `WEEKLY_VIEWS_DIGEST`) in the current language from the stored text. Emails and the CSV payment export are still French-only.

## User roles and business rules

| Role | Access |
|---|---|
| `AU_PAIR` | Requires 32€/30-day subscription to use messaging |
| `FAMILLE` | Free, unlimited access |
| `AGENCE` | — |
| `ADMIN` | Back-office at `/admin` |

Profile status lifecycle: `PENDING → ACTIVE → HIDDEN / SUSPENDED / DELETED`, or `PENDING → REJECTED / DELETED` from moderation. A `REJECTED` user cannot sign in: credentials login throws `account_rejected` (message on `/connexion`), the `signIn` callback refuses OAuth (→ `/connexion?error=account_rejected`), and the `jwt` callback ends any open session.

## Design system

- Primary: `#E87722` (orange), Secondary: `#1A1A2E` (dark blue)
- Accent background: `#FFF3E0`, Page backgrounds: `#FFFFFF` / `#F5F5F5`
- Font: Inter (Google Fonts)
- UI primitives: `src/components/ui/` (Button, Badge, Card)
- Date inputs: always `DateField` (`src/components/ui/date-field.tsx`, Radix Popover calendar, value `YYYY-MM-DD`, month/year `SelectField`s, Monday-first, today green, selected orange) — never a native `<input type="date">`

## Layout system

- `PublicLayoutWrapper` (`src/components/layout/PublicLayoutWrapper.tsx`) — wraps the root layout; conditionally renders `Navbar` + `Footer`
- `DashboardLayout` — sidebar layout for `/dashboard/*`
- `AdminLayout` — sidebar layout for `/admin/*`

## Countries (DB-backed)

Origin/host countries, flags, and WhatsApp dial codes live in the `Country` model (`type: ORIGIN | HOST`, unique on `name`), seeded from `DEFAULT_COUNTRIES` in `prisma/seed.ts` and editable via `/admin/pays` — they're **not** in `constants.ts`.

- `src/lib/countries.ts` — `getCountriesByType(type?)`, `getCountryFlagMap()` (name → emoji, used by admin pages), `splitPhoneNumber(phone, fallbackCountry, countries)` (splits a stored WhatsApp number into dial code + local number)
- `/api/countries` (GET, public) — returns `{ origin: CountryDTO[], host: CountryDTO[] }` (active only, `{ name, flag, dialCode }`)
- `src/hooks/useCountries.ts` — client hook fetching `/api/countries`, used by registration/profile forms and the admin profile page for country selects and flag lookups

## Key constants

Public sign-up counters (home `StatsSection`, login page via `GET /api/stats`) are `AU_PAIRS_BASE_COUNT` (2000) / `FAMILIES_BASE_COUNT` (1500) + the number of non-`DELETED` profiles (`getPublicStats()` in `src/lib/public-stats.ts`); the home page is `force-dynamic` for this.

`src/lib/constants.ts` — `LANGUAGES`, subscription price (`SUBSCRIPTION_PRICE_EUR = 32`, `SUBSCRIPTION_PRICE_XOF = 20800`, `SUBSCRIPTION_DAYS = 30`), `EDUCATION_LEVELS`, `DURATIONS`.

## Environment variables

All keys are in `.env` (not `.env.local`). Required:

```
DATABASE_URL
NEXTAUTH_URL / NEXTAUTH_SECRET
GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET
FACEBOOK_CLIENT_ID / FACEBOOK_CLIENT_SECRET
NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY
NEXT_PUBLIC_APP_URL
ADMIN_EMAIL / ADMIN_PASSWORD / ADMIN_NAME (optional — seeds an ADMIN account on `npm run dev`)
CRON_SECRET (required in prod by the cron routes `/api/cron/weekly-profile-views` and `/api/cron/purge-activity-logs`: `Authorization: Bearer ${CRON_SECRET}`, 503 if unset)
```

### Email (Resend)

Resend credentials (`resendApiKey`, `emailFrom`) are **not** environment variables —
they're admin-configurable settings stored on `AppSettings` (`app_settings` table),
edited at `/admin/parametres/email` via `/api/admin/constants`. `src/lib/mail.ts`'s
`sendMail()` loads them from `getAppSettings()` on every call and logs a clear
`[mail]` error (never throws) if either is missing or Resend rejects the send.
See `docs/email-resend.md` for setup, local testing, and production deployment.

### Au pair subscription page

`/dashboard/au-pair/abonnement` has three tabs (current subscription, plan & payment, payment history), fed by `GET /api/subscription` (latest subscription + `history[]`; an `ACTIVE` row past `expiresAt` is returned as `EXPIRED`). The pay button is disabled while a subscription is active, and `POST /api/payments/checkout` also refuses with `409` in that case (no early renewal).

### Payments — active provider switch

`AppSettings.paymentProvider` (`"fedapay" | "geniuspay" | "saspay"`, default `fedapay`) picks the
aggregator used for **new** payments. The client always calls `POST /api/payments/checkout`,
which delegates to the active provider's checkout route and returns `{ provider,
transactionId, checkoutUrl }`; the client then polls `/api/payments/{provider}/verify`.
The inactive provider's keys stay saved and its verify/webhook routes keep working, so
payments started before a switch still complete. Switching is done from the "Agrégateur
de paiement" block on `/admin/parametres/paiements` ("Moyens de paiement", one tab per provider; old `/admin/parametres/{fedapay,geniuspay}` URLs redirect there)
(`src/components/admin/payments/`: `ProviderCard` + generic `ProviderSettingsForm`); `/api/admin/constants` refuses to activate a provider
whose required keys are missing (public + secret; SasPay: secret only — per-provider key lists in
`PROVIDER_KEYS`, `src/components/admin/payments/types.ts`). Helpers in `src/lib/payments.ts`
(`resolveActiveProvider`, `isProviderConfigured`, `activateSubscriptionForPayment`).

### Payments (SasPay — Mobile Money, Wave, cards)

`saspaySecretKey` (`sk_test_…` / `sk_live_…`) / `saspayWebhookSecret` (the webhook `signing_secret`) on
`AppSettings`, edited in the SasPay tab of `/admin/parametres/paiements` (the API refuses a key without
one of those prefixes). Auth `Authorization: Bearer <key>`; the **base URL** picks the environment and is
derived from the key prefix: `sk_test_` → `https://sandbox-api.saspay.me/api/v1` (separate sandbox
account), `sk_live_` → `https://api.saspay.me/api/v1` (`src/lib/saspay.ts`, plain `fetch`, accepts both the
`{ success, data }` envelope and bare objects). Amounts are decimal strings (`"20800.00"`).

- Hosted checkout: `POST /checkout-sessions/` (`expires_at` = +1 h, `return_url` = abonnement page, only
  followed on success). SasPay does **not** return our `metadata` (not in `/verify/` nor webhooks), so each
  session is stored in `PaymentCheckout` (`payment_checkouts`: `provider`, `externalId` = session id,
  `userId`, `status` PENDING|PAID|EXPIRED|CANCELLED, `transactionId`). The client's `transactionId` is the
  **session id**; ownership is checked against that row.
- `syncSaspayCheckout()` (`src/lib/saspay-checkout.ts`, shared by verify, webhook and the script):
  `GET /checkout-sessions/{id}/status/` → `transaction_id` → `GET /payments/{id}/verify/`; only `SUCCESS`
  delivers. The checkout row is flipped to PAID and the `Subscription` created in one Prisma transaction
  (`paymentId` = SasPay transaction id). A failed transaction keeps the session pending (the payer can retry
  on the hosted page); only EXPIRED / CANCELLED sessions are rejected.
- Webhook `POST /api/webhooks/saspay`: `X-Webhook-Signature` = hex HMAC-SHA256 of
  `` `${X-Webhook-Timestamp}.${rawBody}` ``, 5 min tolerance. Payload is only a trigger: `transaction.*` →
  `reconcileSaspayTransaction(data.id)` (linked session, else the ≤ 20 open sessions of the last 48 h);
  unmatched `transaction.success` → 503 so SasPay retries. Other events → 200.
- CLI: `npx tsx scripts/saspay.ts check` (key + env via `GET /pricing/my-rates/`), `reconcile [--apply]`,
  `--prod` for `.env.production`.

### Payments (GeniusPay — Wave, Orange/MTN/Moov Money, cards)

`geniuspayPublicKey` / `geniuspaySecretKey` / `geniuspayWebhookSecret` on `AppSettings`,
edited in the GeniusPay tab of `/admin/parametres/paiements`. Single base URL
`https://geniuspay.ci/api/v1/merchant` for sandbox and live (environment follows the key
prefix `pk_sandbox_`/`pk_live_`), auth via `X-API-Key` + `X-API-Secret` headers
(`src/lib/geniuspay.ts`). Hosted checkout mode (`POST /payments` without
`payment_method` → `checkout_url`), `metadata.user_id` maps a payment back to the user,
the payment `reference` (`MTX-…`) is the transaction id and the `Subscription.paymentId`.
Statuses: `completed` = success; `failed`/`cancelled`/`expired`/`refunded` = failure;
`pending`/`processing` = pending. Webhook `POST /api/webhooks/geniuspay` checks
`X-Webhook-Signature` = HMAC-SHA256 of `` `${X-Webhook-Timestamp}.${payload}` `` (5 min
tolerance), then re-fetches `GET /payments/{reference}` before writing. A re-fetched
`refunded` status sets the linked `Subscription` to `REFUNDED` (`revokeSubscriptionForRefund`
in `src/lib/payments.ts`, also used by the FedaPay webhook), which cuts access since checks require `ACTIVE`.

### Payments (FedaPay — Mobile Money & cards)

`fedapayPublicKey`, `fedapaySecretKey`, `fedapayWebhookSecret` and
`fedapayEnvironment` are **not** environment variables — they're
admin-configurable settings stored on `AppSettings` (`app_settings` table),
edited in the FedaPay tab of `/admin/parametres/paiements` via `/api/admin/constants`.
`fedapayEnvironment` (`"sandbox" | "live"`) is an **explicit** admin choice:
FedaPay's own SDK requires calling `setEnvironment()` rather than inferring it
from the key prefix, so the app can't auto-detect it either. API base URL is
derived from it: `https://sandbox-api.fedapay.com/v1` or
`https://api.fedapay.com/v1` (`fedapayBaseUrl()` in `src/lib/fedapay.ts`, which
also holds the header/signature/reference helpers). No SDK dependency — plain
`fetch`.

FedaPay uses the **hosted checkout redirect** flow (the officially recommended
starting point — covers all operators and cards without hardcoding per-country
`mode` values):

- `POST /api/payments/fedapay/checkout` — creates a transaction
  (`amount` = `settings.subscriptionPriceXof`, `currency.iso: "XOF"` always),
  then `POST /transactions/{id}/token` to get a hosted checkout `url`.
  `merchant_reference` is `AUPAIR-{userId}-{timestamp}`
  (`buildMerchantReference`/`parseUserIdFromMerchantReference` in
  `src/lib/fedapay.ts`) — the only way to map a transaction back to a user,
  since FedaPay's webhook payload carries no email. The client opens the
  returned `url` in a new tab and polls verify; FedaPay's page handles
  operator/card selection and OTP itself, so there's no `/countries` or
  `/operators` proxy route.
- `POST /api/payments/fedapay/verify` — polled by the client with
  `{ transactionId }`; re-fetches the transaction from FedaPay (`GET
  /transactions/{id}`) rather than trusting client-supplied status. FedaPay has
  7 statuses (`pending`, `approved`, `declined`, `canceled`, `refunded`,
  `transferred`, `expired`) mapped to success (`approved`/`transferred`),
  failure, or still-pending. Creates the `Subscription` row on success,
  idempotent on `paymentId` (the FedaPay transaction id).
- `POST /api/webhooks/fedapay` — server-to-server notification; verifies the
  `X-FEDAPAY-SIGNATURE` header (format `t=<timestamp>,s=<hex>`, HMAC-SHA256 of
  `` `${timestamp}.${rawBody}` `` with `fedapayWebhookSecret` — a **separate**
  secret from the API secret key, confirmed from the `fedapay-node` SDK
  source), then re-fetches the canonical transaction status server-side before
  writing (never trusts the webhook payload's embedded status), same idempotent
  `Subscription` creation as verify.
