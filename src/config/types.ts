import { z } from 'zod';

export const ROLES = ['default', 'planner', 'builder', 'reviewer', 'fast', 'tester'] as const;
export type Role = (typeof ROLES)[number];

const ModelRef = z.object({
  provider: z.string(), model: z.string(),
  apiKeyEnv: z.string().optional(), contextTokens: z.number().optional(),
});
const Provider = z.object({
  baseUrl: z.string().url(), apiKeyEnv: z.string().optional(), apiKey: z.string().optional(), rpm: z.number().optional(),
  /** 'claude-cli' runs the local `claude` CLI (temporary, uses the user's Claude plan); baseUrl is then only a placeholder such as claude-cli://local. */
  kind: z.enum(['openai', 'claude-cli']).optional(),
});

export const ConfigSchema = z.object({
  providers: z.record(Provider),
  models: z.record(ModelRef),
  fallback: z.array(z.object({ provider: z.string(), model: z.string() })).default([]),
  limits: z.object({
    maxBuildRetries: z.number().default(3), maxEscalationsPerRun: z.number().default(3),
    maxFeedbackRounds: z.number().default(1), maxReviewFixRounds: z.number().int().min(0).default(1),
    reviewDiffChars: z.number().int().min(1000).default(12000), reviewMaxChunks: z.number().int().min(1).default(4), maxTaskTokens: z.number().default(60000), maxParallelTasks: z.number().int().min(1).max(8).default(1), hiddenTests: z.boolean().default(false),
    commandTimeoutSec: z.number().default(300),
    tokensPerMinute: z.number().optional(), historyKeepSteps: z.number().default(3),
    failoverWaitMs: z.number().default(8000), buildContextTokens: z.number().default(2000), builderMaxSteps: z.number().default(40),
    designContextTokens: z.number().int().min(500).default(8000), maxUiTaskTokens: z.number().default(150000),
  }).default({}),
  observability: z.object({ captureContent: z.boolean().default(true), maxBlobBytes: z.number().int().min(1000).default(2_000_000) }).default({}),
  reporter: z.object({ url: z.string().nullable().default(null), token: z.string().nullable().default(null), intervalSec: z.number().default(60) }).default({}),
  gates: z.object({ disabled: z.array(z.string()).default([]) }).default({}),
  publish: z.object({
    enabled: z.boolean().default(false), remote: z.string().default('origin'), trunk: z.string().default('main'), tagPrefix: z.string().default('v'),
    pushBranch: z.boolean().default(true), mergeToTrunk: z.boolean().default(true), upstream: z.string().optional(),
    mode: z.enum(['auto', 'trunk', 'pr']).default('auto'), prMergeMethod: z.enum(['squash', 'merge', 'rebase']).default('squash'), prWaitSec: z.number().int().min(0).default(300),
  }).default({}),
  pricing: z.record(z.object({ inputPerM: z.number().min(0), outputPerM: z.number().min(0) })).default({}),
  team: z.object({ name: z.string().default('software-factory') }).default({}),
  browser: z.object({ enabled: z.boolean().default(true), timeoutSec: z.number().int().min(5).default(45) }).default({}),
  verification: z.object({ freshClone: z.boolean().default(true) }).default({}),
  git: z.object({ name: z.string().min(1).default('software-factory'), email: z.string().min(3).default('factory@users.noreply.github.com') }).default({}),
  revealMode: z.boolean().default(false),
  queue: z.object({ maxConcurrentRuns: z.number().int().min(1).default(1) }).default({}),
  deploy: z.object({ enabled: z.boolean().default(false), smokePath: z.string().default('/'), startTimeoutSec: z.number().default(30) }).default({}),
});
export type FactoryConfig = z.infer<typeof ConfigSchema>;

export interface ResolvedModel {
  role: Role; provider: string; model: string; baseUrl: string; apiKey?: string; contextTokens: number; kind?: 'openai' | 'claude-cli';
}

export const DEFAULT_CONFIG = {
  providers: {
    groq: { baseUrl: 'https://api.groq.com/openai/v1', apiKeyEnv: 'GROQ_API_KEY' },
    openrouter: { baseUrl: 'https://openrouter.ai/api/v1', apiKeyEnv: 'OPENROUTER_API_KEY' },
  },
  models: {
    default: { provider: 'groq', model: 'openai/gpt-oss-120b' },
    planner: { provider: 'groq', model: 'openai/gpt-oss-120b' },
    builder: { provider: 'groq', model: 'openai/gpt-oss-120b' },
    reviewer: { provider: 'groq', model: 'openai/gpt-oss-120b' },
    fast: { provider: 'groq', model: 'openai/gpt-oss-20b' },
  },
  fallback: [],
};
