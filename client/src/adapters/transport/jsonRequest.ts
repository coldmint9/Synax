import type { ApiRequestOptions } from "./origin";

export function jsonRequest(
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  body: unknown,
  options?: Pick<ApiRequestOptions, "silent">,
): ApiRequestOptions {
  return { method, body: JSON.stringify(body), ...options };
}
