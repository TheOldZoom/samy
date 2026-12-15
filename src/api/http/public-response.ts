export function publicJson(
  data: unknown,
  status = 200,
  extra: Record<string, string> = {},
) {
  return Response.json(data, {
    status,
    headers: {
      "Cache-Control": "public, max-age=15",
      "X-Content-Type-Options": "nosniff",
      ...extra,
    },
  });
}
