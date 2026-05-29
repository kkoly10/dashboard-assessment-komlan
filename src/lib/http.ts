import { NextResponse } from "next/server";

// Every reporting endpoint returns live numbers, so nothing may be cached.
const NO_STORE = { "Cache-Control": "no-store" } as const;

/** JSON response with the mandatory no-store header. */
export function jsonNoStore(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

/** Plain-body (e.g. CSV) response with no-store plus a content type. */
export function bodyNoStore(body: string, contentType: string): NextResponse {
  return new NextResponse(body, {
    headers: { "Content-Type": contentType, "Cache-Control": "no-store" },
  });
}
