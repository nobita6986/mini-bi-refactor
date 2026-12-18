# VerdantPulse — Indoor Greenhouse & Hydroponic Sensor Telemetry Log

VerdantPulse is a self-hosted hobby web dashboard for logging indoor greenhouse microclimate readings, hydroponic reservoir measurements (pH, EC, water temperature), lighting schedules, and nutrient dosing notes.

Built with **Next.js (App Router)**, **React**, **TypeScript**, **Tailwind CSS**, and **PostgreSQL**.

## Features

- **Zone & Rack Profiles**: Organize grow tents, shelf racks, and reservoir tanks with target temperature, humidity, and photoperiod ranges.
- **Sensor Telemetry Timeline**: Record periodic readings for ambient air temperature, relative humidity, VPD, solution pH, and electrical conductivity (EC / TDS).
- **Nutrient & Maintenance Log**: Track water changes, nutrient top-offs, calibration reminders, and filter replacements with photo notes.
- **Threshold Alerts**: Highlight out-of-range reservoir pH drift or high canopy temperature trends across recent 7-day and 30-day windows.
- **Row-Level Database Isolation**: PostgreSQL tables enforce strict row-level security and versioned SQL stored procedures.

## Tech Stack

| Layer | Technology |
| --- | --- |
| Framework | Next.js 16 (App Router) & React 19 |
| Language | TypeScript 5 (`strict`) |
| Styling | Tailwind CSS 4 |
| Database | PostgreSQL 18 (with versioned SQL migrations) |
| Validation | Zod 4 |
| Package Manager | `pnpm` |

## Getting Started

Prerequisites: **Node.js >= 20.9** and **pnpm**.

```bash
pnpm install
cp .env.example .env.local
pnpm dev
```

Open `http://localhost:3000` in your browser to view the local telemetry dashboard.

## Common Scripts

| Command | Description |
| --- | --- |
| `pnpm dev` | Start the local Next.js development server |
| `pnpm build` | Create an optimized production build |
| `pnpm start` | Run the compiled production server |
| `pnpm typecheck` | Run TypeScript static type checking (`tsc --noEmit`) |
| `pnpm lint` | Run ESLint across application files |
| `pnpm test` | Execute unit and database regression suites |

## Database Migrations

SQL migrations live in `supabase/migrations/` and are ordered chronologically by filename prefix (`YYYYMMDDHHMMSS_<description>.sql`). Each migration runs inside a single database transaction and records its SHA-256 checksum in `public.schema_migrations`.

- Never edit an already-applied migration file; always add a new forward migration.
- Never commit `.env.local`, credentials, or private keys to version control.

## License

MIT
