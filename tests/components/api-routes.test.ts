import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { GET as authRedirectGet } from "@/app/api/auth/redirect/route";
import { POST as verifyCatalogPost } from "@/app/api/catalog/verify/route";
import { POST as createOrderPost } from "@/app/api/orders/create/route";
import { POST as trackOrderPost } from "@/app/api/orders/track/route";

describe("Auth redirect and API route hardening", () => {
  it("preserves recovery query parameters and blocks open-redirect URLs in /api/auth/redirect", () => {
    const pkceReq = new Request(
      "https://nextvo.shop/api/auth/redirect?code=pkce-123&type=recovery&next=//evil.example",
    );
    const pkceRes = authRedirectGet(pkceReq);
    expect(pkceRes.status).toBe(307);
    const location = new URL(pkceRes.headers.get("location")!);
    expect(location.origin).toBe("https://nextvo.shop");
    expect(location.pathname).toBe("/reset-password");
    expect(location.searchParams.get("code")).toBe("pkce-123");
    expect(location.searchParams.get("type")).toBe("recovery");

    const hashTokenReq = new Request(
      "https://nextvo.shop/api/auth/redirect?token_hash=tok-abc&type=recovery",
    );
    const hashRes = authRedirectGet(hashTokenReq);
    const hashLoc = new URL(hashRes.headers.get("location")!);
    expect(hashLoc.searchParams.get("token_hash")).toBe("tok-abc");
    expect(hashLoc.searchParams.get("type")).toBe("recovery");
  });

  it("enforces actual payload byte limits on /api/catalog/verify even when Content-Length is omitted", async () => {
    const oversizedPayload = JSON.stringify({ ids: ["x".repeat(17_000)] });
    const req = new Request("https://nextvo.shop/api/catalog/verify", {
      method: "POST",
      body: oversizedPayload,
    });
    const headers = new Headers(req.headers);
    headers.delete("content-length");
    const chunkedReq = new Request("https://nextvo.shop/api/catalog/verify", {
      method: "POST",
      headers,
      body: oversizedPayload,
    });

    const res = await verifyCatalogPost(chunkedReq);
    expect(res.status).toBe(413);
  });

  it("keeps public order creation and public tracking closed with 410 Gone", async () => {
    const createRes = await createOrderPost();
    const trackRes = await trackOrderPost();
    expect(createRes.status).toBe(410);
    expect(trackRes.status).toBe(410);
  });
});
