import { z } from 'zod';

export const protocolVersion = 1;
export const id = z.uuid();
export const sha = z.string().regex(/^[a-f0-9]{40}$/);
export const repository = z.string().regex(/^https:\/\/github\.com\/[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+$/)
  .refine(value => !/\/(?:\.|\.\.|\.git)$/.test(value), 'Enter a GitHub repository URL');
export const branch = z.string().max(200).regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/)
  .refine(value => !value.includes('..') && !value.includes('@{') &&
    value.split('/').every(part => part && !part.startsWith('.') && !part.endsWith('.') && !part.endsWith('.lock') && !part.endsWith('.git')));
const name = z.string().trim().min(1).max(100);
export const message = z.string().trim().min(1).max(16_000);
const key = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
export const agentModes = ['delegate', 'investigate', 'draft', 'critique', 'revise', 'implement', 'review'] as const;
export const agentMode = z.enum(agentModes);
export const modes = [...agentModes, 'inspect', 'deliver'] as const;
export type Mode = typeof modes[number];
export type AgentMode = typeof agentModes[number];
export const geminiOptions = z.object({
  model: z.string().regex(/^gemini-[a-z0-9][a-z0-9.-]{0,63}$/),
  maxTurns: z.number().int().min(1).max(100),
});
export const openCodeOptions = z.object({
  model: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,95}$/).refine(name => !['constructor', 'prototype'].includes(name)),
  port: z.number().int().min(1).max(65535),
  maxRequests: z.number().int().min(1).max(100),
});
export const adapterManifest = z.object({
  version: z.literal(1),
  provider: z.enum(['codex', 'reference', 'claude', 'gemini', 'opencode', 'process']),
  start: z.literal('process'), prompt: z.literal('stdin'), cancellation: z.literal('process-tree'),
  stream: z.enum(['status', 'events']), resume: z.literal(false), structured: z.literal(true),
  permissions: z.enum(['restricted-files', 'codex-sandbox', 'trusted-process']),
  discussion: z.enum(['live', 'snapshot']), artifacts: z.literal('worktree'),
  usage: z.enum(['unknown', 'estimate', 'offline', 'tokens']),
  gemini: geminiOptions.optional(),
  opencode: openCodeOptions.optional(),
  maxBudgetUsd: z.number().min(0.01).max(10000).optional(),
}).refine(value => {
  if (value.provider === 'gemini' || value.provider === 'opencode') {
    return Boolean(value.gemini) === (value.provider === 'gemini') &&
      Boolean(value.opencode) === (value.provider === 'opencode') &&
      value.usage === 'tokens' && value.permissions === 'restricted-files' &&
      value.discussion === 'snapshot' && value.maxBudgetUsd === undefined;
  }
  if (value.gemini || value.opencode || value.usage === 'tokens') return false;
  return value.provider === 'claude'
    ? value.maxBudgetUsd !== undefined && value.usage === 'estimate' && value.permissions === 'restricted-files' && value.discussion === 'snapshot'
    : value.maxBudgetUsd === undefined && value.usage !== 'estimate';
}, 'Invalid provider budget or permissions');
export type AdapterManifest = z.infer<typeof adapterManifest>;
export const capability = z.object({ name: key, modes: z.array(agentMode).min(1).max(agentModes.length), manifest: adapterManifest.optional() });
export const agent = z.object({ runnerId: id, adapter: key });
export type Agent = z.infer<typeof agent>;

export const transferSource = z.strictObject({
  jobId: id, revisionId: id, attempt: z.number().int().nonnegative(), status: z.enum(['queued', 'failed']),
  from: agent.strict(),
});
export const transferRequest = transferSource.extend({
  version: z.number().int().nonnegative(),
  to: agent.extend({ manifest: adapterManifest }).strict(),
  confirmed: z.literal(true),
});
export type TransferSource = z.infer<typeof transferSource>;
export type TransferRequest = z.infer<typeof transferRequest>;
export type TransferOptions = {
  version: number;
  destinations: (TransferRequest['to'] & { name: string })[];
};

const storedRepository = z.union([repository, z.literal('local')]);
const attempts = z.number().int().min(1).max(10000);
export const runLimits = z.object({ attempts, minutes: z.number().int().min(1).max(1440) });
export const budgetIncrease = z.object({ generation: z.number().int().positive(), previous: attempts, attempts });
export type BudgetIncrease = z.infer<typeof budgetIncrease>;
export const verificationCommand = z.object({
  executable: z.string().min(1).max(200).regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/),
  args: z.array(z.string().max(1024)).max(64),
});
export const projectSetup = z.object({
  direct: z.strictObject({
    compare: z.strictObject({ employeeId: id, agent: agent.strict() }).optional(),
    employeeId: id, acceptance: z.array(message).min(1).max(12), check: verificationCommand.strict(),
  }).optional(),
  limits: runLimits.optional(),
  name, repository: storedRepository, branch, objective: message, constraints: z.string().max(16_000),
  runnerIds: z.array(id).min(1).max(40), lead: agent, publisherId: id,
});
export type ProjectSetup = z.infer<typeof projectSetup>;

export const brief = z.object({ name, repository: storedRepository, branch, objective: message, constraints: z.string().max(16_000) });
export const contextSchema = brief.extend({ id, localRepository: z.string().min(1).optional(), base: sha.nullable(), generation: z.number().int().positive() });
export type ProjectContext = z.infer<typeof contextSchema>;

export const question = z.object({ prompt: message, options: z.array(name).max(8) });
const assignment = z.object({ focus: z.enum(['architecture', 'implementation', 'verification']), brief: message });
const delegation = z.object({ investigations: z.array(assignment).max(3), question: question.nullable() });
export const taskSchema = z.object({
  id: key, title: name, instructions: message, role: key,
  dependsOn: z.array(key).max(32), acceptance: z.array(message).min(1).max(12),
});
export const planSchema = z.object({
  summary: message,
  teams: z.array(z.object({ id: key, name, mission: message })).min(1).max(12),
  roles: z.array(z.object({ id: key, team: key, title: name, agent })).min(1).max(24),
  tasks: z.array(taskSchema).min(1).max(32),
  checks: z.array(verificationCommand).min(1).max(12),
});
export const planResponse = z.object({ plan: planSchema.nullable(), question: question.nullable() });

export const reviewer = agent.extend({ employeeId: id });
export type Reviewer = z.infer<typeof reviewer>;
export const assessment = z.object({
  criteria: z.array(z.object({ passed: z.boolean(), evidence: z.string().trim().min(1).max(2000) })).min(1).max(12),
});
export type Assessment = z.infer<typeof assessment>;
export const resultSchemas = {
  review: assessment,
  delegate: delegation,
  investigate: z.object({ summary: message, findings: z.array(message).max(30) }),
  draft: planResponse,
  critique: z.object({ summary: message, findings: z.array(message).max(30) }),
  revise: planResponse,
  implement: z.object({ summary: message, checks: z.array(name).max(30) }),
};
const commitSchema = z.object({ task: key, ref: branch, sha, summary: message, checks: z.array(name).max(30) });
export const completionSchemas = {
  ...resultSchemas,
  review: assessment.extend({ sha }),
  inspect: z.object({ sha }),
  implement: commitSchema,
  deliver: z.object({ url: z.url().nullable(), branch: branch.optional(), sha, base: sha, checks: z.array(name).min(1).max(12) }),
};
export type Plan = z.infer<typeof planSchema>;
export type Task = z.infer<typeof taskSchema>;
export type Commit = z.infer<typeof commitSchema>;
export type Question = z.infer<typeof question>;
export type Command = z.infer<typeof verificationCommand>;
export type Finding = z.infer<typeof resultSchemas.investigate>;

export const townHallMessage = z.object({
  text: z.string().trim().min(1).max(4_000), replyTo: id.nullable().optional(),
});
export type TownHallMessage = z.infer<typeof townHallMessage>;
export const ownerMessage = townHallMessage.extend({
  receipt: z.strictObject({
    id: z.uuidv4().toLowerCase(), projectId: id, generation: z.number().int().positive(),
  }).optional(),
});
export type OwnerMessage = z.infer<typeof ownerMessage>;
export const townHallCursor = z.object({ after: id.optional() });
export const townHallRead = townHallCursor.extend({ waitSeconds: z.number().int().min(0).max(20).optional() });
export const townHallConnection = z.object({
  url: z.string().regex(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/),
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});
export type TownHallConnection = z.infer<typeof townHallConnection>;
export const townHallPost = townHallMessage.extend({
  meetingId: id.optional(),
  id, replyTo: id.nullable(), kind: z.enum(['owner', 'agent', 'github']),
  author: name, role: name, generation: z.number().int().positive(),
  jobId: id.nullable(), createdAt: z.string(),
});
export type TownHallPost = z.infer<typeof townHallPost>;

export const hireProfile = z.object({ name, title: name, managerId: id.nullable().default(null) });
export type Hire = z.infer<typeof hireProfile>;
export type Employee = Hire & { id: string; paused: boolean; retired?: boolean };
export const staffAction = z.discriminatedUnion('type', [
  z.object({ type: z.literal('pause'), paused: z.boolean(), preview: z.string().regex(/^[a-f0-9]{64}$/).optional() }),
  z.object({ type: z.literal('report'), managerId: id.nullable() }),
]);
export type StaffAction = z.infer<typeof staffAction>;
export const staffing = z.array(z.object({ roleId: key, employeeId: id })).max(24);
export type Staffing = z.infer<typeof staffing>;
const employeeSnapshot = z.object({ id, name, title: name });
export type EmployeeSnapshot = z.infer<typeof employeeSnapshot>;
export const jobInput = z.object({
  employee: employeeSnapshot.optional(),
  discussion: z.array(townHallPost).max(24).optional(),
  evidence: z.array(z.object({ mode: agentMode, label: name, report: z.json() })).default([]),
  decisions: z.array(z.object({ question: message, answer: message })).default([]),
  roster: z.array(z.object({ id, name, adapters: z.array(capability) })).default([]),
  focus: assignment.optional(),
  plan: planSchema.optional(),
  task: taskSchema.optional(),
  submission: commitSchema.optional(),
  repair: z.object({ submission: commitSchema, assessment }).optional(),
  reviewedBase: sha.optional(),
  commits: z.array(commitSchema).default([]),
});
export type JobInput = z.input<typeof jobInput>;
// Only the coordinator can attach a page at lease time. Stored job inputs
// deliberately omit this field, including when reading portable projects.
export const taskReference = z.strictObject({
  id, revision: z.number().int().positive(), title: z.string().max(140), source: z.string().max(500),
  body: z.string().max(8000), owner: name, verifiedBy: name, verifiedAt: z.iso.datetime(), expiresAt: z.iso.datetime(),
});
export const runnerJob = z.object({
  version: z.literal(protocolVersion), id, attempt: z.number().int().positive(),
  mode: z.enum(modes), label: name, project: contextSchema, input: jobInput.extend({ knowledge: taskReference.optional() }),
  adapter: key.nullable(), expectedManifest: adapterManifest.optional(), liveDiscussion: z.literal(true).optional(),
});
export type RunnerJob = z.infer<typeof runnerJob>;
export const adapterJob = runnerJob.extend({ mode: agentMode, workspace: z.string().min(1), townHall: townHallConnection.optional() });
export type AdapterJob = z.infer<typeof adapterJob>;
export const adapterEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('progress'), message: name }),
  townHallMessage.extend({ type: z.literal('message') }),
  z.object({ type: z.literal('result'), result: z.json() }),
]);
export const runnerRegistration = z.object({
  timed: z.literal(true).optional(),
  name, slots: z.number().int().min(1).max(16), publisher: z.boolean(),
  adapters: z.array(capability).min(1).max(24),
}).refine(value => new Set(value.adapters.map(item => item.name)).size === value.adapters.length,
  'Adapter names must be unique');
export type Registration = z.infer<typeof runnerRegistration>;
