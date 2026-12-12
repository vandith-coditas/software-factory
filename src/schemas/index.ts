import { z } from 'zod';

export const AssumptionSchema = z.object({
  what: z.string(), why: z.string(), alternative: z.string().default(''), reverse: z.string().default(''),
});
export type Assumption = z.infer<typeof AssumptionSchema>;

export const ConventionsSchema = z.object({
  stack: z.array(z.string()),
  packageManager: z.enum(['npm', 'pnpm', 'yarn', 'none']),
  commands: z.object({
    install: z.string().optional(), test: z.string().optional(), lint: z.string().optional(),
    typecheck: z.string().optional(), build: z.string().optional(), start: z.string().optional(),
  }),
  standardsDocs: z.array(z.string()),
  standardsSummary: z.string(),
  testLayout: z.string(),
  packs: z.array(z.string()),
  notes: z.array(z.string()),
});
export type Conventions = z.infer<typeof ConventionsSchema>;

export const SpecSchema = z.object({
  goal: z.string(),
  userStories: z.array(z.string()).default([]),
  acceptanceCriteria: z.array(z.string()),
  outOfScope: z.array(z.string()).default([]),
  assumptions: z.array(AssumptionSchema).default([]),
});
export type Spec = z.infer<typeof SpecSchema>;

export const TaskStatus = z.enum(['pending', 'running', 'done', 'failed', 'parked']);
export const TaskSchema = z.object({
  id: z.string(), title: z.string(), description: z.string(),
  files: z.array(z.string()).default([]), dependsOn: z.array(z.string()).default([]),
  test: z.string(), acceptance: z.string(),
  /** Sunset components a UI task will use (planner's choice); selects the docs the builder is given. */
  components: z.array(z.string()).optional(),
  status: TaskStatus.default('pending'),
  commit: z.string().optional(), note: z.string().optional(), baseSha: z.string().optional(),
});
export type Task = z.infer<typeof TaskSchema>;
export const PlanSchema = z.object({ tasks: z.array(TaskSchema) });
export type Plan = z.infer<typeof PlanSchema>;

export const CommandStepSchema = z.object({ name: z.string(), command: z.string(), ok: z.boolean(), output: z.string() });
export const VerifyResultSchema = z.object({
  taskId: z.string(), passed: z.boolean(), steps: z.array(CommandStepSchema),
  notVerified: z.array(z.string()), verified: z.boolean().default(true), tests: z.object({ passed: z.number(), failed: z.number() }),
});
export type VerifyResult = z.infer<typeof VerifyResultSchema>;

export const GateResultSchema = z.object({
  name: z.string(), blocking: z.boolean(), passed: z.boolean(), verified: z.boolean().default(true), detail: z.string(),
});
export type GateResult = z.infer<typeof GateResultSchema>;

export const ReviewSchema = z.object({
  gates: z.array(GateResultSchema),
  findings: z.array(z.object({
    kind: z.enum(['code', 'security', 'standards']), severity: z.enum(['info', 'warn', 'blocker']),
    file: z.string().optional(), message: z.string(),
  })),
  passed: z.boolean(),
});
export type Review = z.infer<typeof ReviewSchema>;

export const DeploySchema = z.object({ ok: z.boolean(), verified: z.boolean(), detail: z.string() });
export type DeployResult = z.infer<typeof DeploySchema>;

export const TicketSchema = z.object({
  id: z.string(), title: z.string(), description: z.string(),
  source: z.enum(['verify', 'review', 'deploy', 'task']), createdAt: z.number(),
});
export type Ticket = z.infer<typeof TicketSchema>;

export const ReportSchema = z.object({
  runId: z.string(), status: z.string(), tasksDone: z.number(), tasksTotal: z.number(),
  commits: z.array(z.string()), tests: z.object({ passed: z.number(), failed: z.number() }),
  tokens: z.object({ input: z.number(), output: z.number(), calls: z.number() }),
  humanInputs: z.number(), assumptions: z.number(), escalations: z.number(),
  notVerified: z.array(z.string()), tickets: z.number(), elapsedSec: z.number(),
  publish: z.object({ branch: z.string().optional(), trunkCommit: z.string().optional(), tag: z.string().optional(), skipped: z.array(z.string()), pr: z.object({ number: z.number(), url: z.string(), state: z.enum(['open', 'auto_merge', 'merged']) }).optional() }).optional(),
});
export type Report = z.infer<typeof ReportSchema>;
