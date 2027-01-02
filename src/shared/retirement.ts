import { z } from 'zod';

export type Responsibility = {
  kind: 'project' | 'schedule' | 'department' | 'team' | 'report';
  id: string;
  name: string;
};

export interface RetirementPreview {
  employeeId: string;
  retired: boolean;
  responsibilities: Responsibility[];
  preview: string;
}

export const retirementChange = z.strictObject({
  retired: z.boolean(),
  preview: z.string().regex(/^[a-f0-9]{64}$/),
  confirm: z.literal(true),
});
export type RetirementChange = z.infer<typeof retirementChange>;
