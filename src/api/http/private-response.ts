export type Body = Record<string, unknown>;
export type Result = {
  status: number;
  data?: unknown;
  error?: { message: string };
  headers?: Record<string, string>;
};
export const fail = (status: number, message: string): Result => ({
  status,
  error: { message },
});
export const okay = (data: unknown): Result => ({ status: 200, data });
export const str = (v: unknown) => (typeof v === "string" ? v : "");
export const snowflake = (v: unknown) =>
  typeof v === "string" && /^\d{15,22}$/.test(v);

export function privateJson(result: Result) {
  return Response.json(
    result.status === 200 ? { data: result.data } : { error: result.error },
    { status: result.status, headers: result.headers },
  );
}
