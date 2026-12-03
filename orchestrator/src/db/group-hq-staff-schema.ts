/**
 * 0160 migration identity: named staff in the Growth HQ CRM (src/integrations/group-hq-crm/staff.ts).
 *
 * Code built with this file treats the staff rail as absent while 0160 is pending: ghq_staff_actor does not exist, so
 * every staff action answers 503 'staff_unavailable' and the founder's existing owner path is unchanged. The order is
 * this build on every service and worker first, then apply 0160. A 159-file build that contains the successor bridge in
 * runtime-readiness.ts stays ready after the exact 0160. If another branch lands a 0160 first, rename the .sql file,
 * update the filename here, re-pin the checksum and re-run the migration contract and readiness tests.
 */
export const GROUP_HQ_STAFF_MIGRATION = '0160_group_hq_staff_crm.sql';
export const GROUP_HQ_STAFF_CHECKSUM = '35f3dab6465c7f24081bd0387d2b52a171aa0d2a4a4982e30308477297157960';
