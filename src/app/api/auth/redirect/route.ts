import { NextResponse } from "next/server";

const ALLOWED_QUERY_KEYS = ["code", "token_hash", "type", "error", "error_code", "error_description"];

function safeInternalDestination(nextParam: string | null): string {
  return nextParam && nextParam.startsWith("/") && !nextParam.startsWith("//")
    ? nextParam
    : "/reset-password";
}

export function GET(request: Request) {
  const incoming = new URL(request.url);
  const target = new URL(safeInternalDestination(incoming.searchParams.get("next")), incoming.origin);
  for (const key of ALLOWED_QUERY_KEYS) {
    const value = incoming.searchParams.get(key);
    if (value) target.searchParams.set(key, value);
  }
  return NextResponse.redirect(target);
}
