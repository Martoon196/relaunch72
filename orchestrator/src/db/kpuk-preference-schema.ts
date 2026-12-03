/**
 * 0161 migration identity: KPUK deal-portal marketing preferences (src/integrations/kpuk-preferences/intake.ts).
 *
 * Code built with this file treats the receiver as absent while 0161 is pending: app_private.kpuk_preference_apply does
 * not exist, so a configured receiver answers 503 and the portal keeps and retries its events; an unconfigured one answers
 * 404. Nothing else reads the new tables. The order is this build on every service and worker first, then apply 0161. A
 * 160-file build that contains the successor bridge in runtime-readiness.ts stays ready after the exact 0161.
 *
 * Numbering: the unreleased staff email drafts (0161-0164 on claude/kpuk-staff-email) also start at 0161. Whichever lands
 * second renames its .sql files to follow the other, updates the filename here, re-pins the checksum and re-runs the
 * migration contract and readiness tests.
 */
export const KPUK_PREFERENCE_MIGRATION = '0161_kpuk_marketing_preferences.sql';
export const KPUK_PREFERENCE_CHECKSUM = '1d45245a4db6eb3f8d86ab435891bdcfc5710137dd79d45138d5c97bf26256e0';
