import { z } from 'zod';
import { id, repository } from './protocol.js';

const allowed = z.strictObject({
  implement: z.boolean(), review: z.boolean(),
  // null follows project eligibility, [] denies all values in that category.
  computers: z.array(id).max(100).nullable(),
  repositories: z.array(repository).max(100).nullable(),
  local: z.boolean(),
  minutes: z.number().int().min(1).max(1440).nullable(),
});
export const employeePolicy = z.strictObject({
  version: z.number().int().nonnegative(), rules: allowed,
});
export type EmployeePolicy = z.infer<typeof employeePolicy>;
export const standardPolicy: EmployeePolicy = {
  version: 0, rules: { implement: true, review: true, local: true, computers: null, repositories: null, minutes: null },
};
