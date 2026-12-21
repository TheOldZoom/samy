import { randomUUID } from "node:crypto";
import type Client from "@/classes/Client";

type JobStatus = "queued" | "running" | "completed" | "failed";
export type ModerationProgress = {
  completed: number;
  total: number;
  detail?: string;
};
type ModerationJob = {
  jobId: string;
  guildId: string;
  label: string;
  status: JobStatus;
  completed: number;
  total: number;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  error: string | null;
  message: string | null;
  detail: string | null;
  result?: unknown;
};

const retentionMs = 60 * 60_000;
const jobs = new Map<string, ModerationJob>();
const guildQueues = new Map<string, Promise<void>>();

function pruneJobs() {
  const now = Date.now();
  for (const [jobId, job] of jobs) {
    if (job.finishedAt !== null && now - job.finishedAt >= retentionMs)
      jobs.delete(jobId);
  }
}

function snapshot(job: ModerationJob) {
  const queued = [...jobs.values()]
    .filter(
      (candidate) =>
        candidate.guildId === job.guildId &&
        (candidate.status === "queued" || candidate.status === "running"),
    )
    .sort((a, b) => a.createdAt - b.createdAt);
  const position =
    job.status === "running"
      ? 0
      : queued.findIndex((candidate) => candidate.jobId === job.jobId) + 1 ||
        null;
  const completedDurations = [...jobs.values()]
    .filter(
      (candidate) =>
        candidate.guildId === job.guildId &&
        candidate.status === "completed" &&
        candidate.startedAt !== null &&
        candidate.finishedAt !== null,
    )
    .map((candidate) => candidate.finishedAt! - candidate.startedAt!);
  const averageDurationMs =
    completedDurations.length === 0
      ? null
      : completedDurations.reduce((total, duration) => total + duration, 0) /
        completedDurations.length;
  const estimateRemainingMs = (candidate: ModerationJob) => {
    if (candidate.startedAt === null) return averageDurationMs;
    if (candidate.total > 0 && candidate.completed >= candidate.total) return 0;
    if (candidate.completed > 0 && candidate.total > candidate.completed) {
      const elapsed = Math.max(0, Date.now() - candidate.startedAt);
      return (
        (elapsed / candidate.completed) *
        (candidate.total - candidate.completed)
      );
    }
    return averageDurationMs;
  };
  let etaMs: number | null = null;
  if (job.status === "running") {
    etaMs = estimateRemainingMs(job);
  } else if (job.status === "queued" && position !== null) {
    const jobsAhead = queued.slice(0, position - 1);
    const estimates = jobsAhead.map(estimateRemainingMs);
    if (averageDurationMs !== null) estimates.push(averageDurationMs);
    etaMs =
      estimates.length > 0 && estimates.every((estimate) => estimate !== null)
        ? estimates.reduce((total, estimate) => total + estimate!, 0)
        : null;
  }
  const etaSeconds = etaMs === null ? null : Math.ceil(etaMs / 1000);

  return {
    jobId: job.jobId,
    guildId: job.guildId,
    label: job.label,
    status: job.status,
    completed: job.completed,
    total: job.total,
    queuePosition: position,
    etaSeconds,
    error: job.error,
    message: job.message,
    detail: job.detail,
    result: job.result,
    createdAt: new Date(job.createdAt).toISOString(),
    startedAt:
      job.startedAt === null ? null : new Date(job.startedAt).toISOString(),
    finishedAt:
      job.finishedAt === null ? null : new Date(job.finishedAt).toISOString(),
  };
}

export function queueModerationJob(
  client: Client,
  guildId: string,
  label: string,
  run: (
    report: (progress: ModerationProgress) => void,
  ) => Promise<string | void | { result: unknown }>,
) {
  pruneJobs();
  const job: ModerationJob = {
    jobId: randomUUID(),
    guildId,
    label,
    status: "queued",
    completed: 0,
    total: 0,
    createdAt: Date.now(),
    startedAt: null,
    finishedAt: null,
    error: null,
    message: null,
    detail: null,
  };
  jobs.set(job.jobId, job);

  const previous = guildQueues.get(guildId) ?? Promise.resolve();
  const current = previous.then(async () => {
    job.status = "running";
    job.startedAt = Date.now();
    try {
      const outcome = await run(({ completed, total, detail }) => {
        job.completed = completed;
        job.total = total;
        job.detail = detail ?? null;
      });
      if (typeof outcome === "string") job.message = outcome;
      else if (outcome) job.result = outcome.result;
      job.status = "completed";
    } catch (error) {
      job.status = "failed";
      job.error =
        error instanceof Error ? error.message : "The queued operation failed.";
      client.logger.error(
        { err: error, guildId, jobId: job.jobId, label },
        "Queued moderation operation failed",
      );
    } finally {
      job.finishedAt = Date.now();
    }
  });
  guildQueues.set(guildId, current);
  void current.then(() => {
    if (guildQueues.get(guildId) === current) guildQueues.delete(guildId);
  });

  return snapshot(job);
}

export function getModerationJob(guildId: string, jobId: string) {
  pruneJobs();
  const job = jobs.get(jobId);
  return job?.guildId === guildId ? snapshot(job) : null;
}
