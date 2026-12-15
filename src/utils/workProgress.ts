import { msToHuman } from "./duration";

export function formatWorkProgress(
  label: string,
  completed: number,
  total: number,
  startedAt: number,
) {
  if (!total) return `${label} is starting.`;
  const remaining = Math.max(0, total - completed);
  const estimateMs =
    completed > 0 ? ((Date.now() - startedAt) / completed) * remaining : null;
  return [
    `${label}: **${completed}/${total}** permission changes complete.`,
    estimateMs === null
      ? "Estimating time remaining…"
      : `About **${msToHuman(estimateMs)}** remaining.`,
  ].join("\n");
}
