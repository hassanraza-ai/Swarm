import { z } from 'zod';

// One provider per attempt. Missing measurements are different from a
// reported zero. CLI output and free-form progress text never enter this API.
const tokens = z.number().int().min(0).max(100_000_000_000);
export const measurement = z.discriminatedUnion('provider', [
  z.strictObject({ provider: z.literal('gemini'), tokens }),
  z.strictObject({ provider: z.literal('opencode'), requests: z.number().int().min(1).max(100), tokens: tokens.optional() }),
  z.strictObject({ provider: z.literal('claude'), estimateUsd: z.number().min(0).max(1_000_000) }),
]);
export type Measurement = z.infer<typeof measurement>;
export type Progress = (message: string, measurement?: Measurement) => void;
