import { defineEnvVars } from '@sveltejs/kit/env';

// Private and runtime-only: available from .env in dev and container env in production.
const optional = (value: string | undefined) => value;
export const variables = defineEnvVars({
  IMMICH_URL: { public: false, static: false, schema: optional },
  IMMICH_POLLING_ENABLED: { public: false, static: false, schema: optional },
  IMMICH_POLL_INTERVAL_SECONDS: { public: false, static: false, schema: optional },
  IMMICH_FULL_SCAN_INTERVAL_SECONDS: { public: false, static: false, schema: optional },
  APP_ADMIN_EMAILS: { public: false, static: false, schema: optional },
  IMMICH_CONFIG_FILE: { public: false, static: false, schema: optional }
});
