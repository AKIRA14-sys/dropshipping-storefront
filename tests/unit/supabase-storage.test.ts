import { describe, expect, it, vi } from "vitest";
import { fetchStorageImage, isPublicStorageUrl, STORAGE_MAX_IMAGE_BYTES } from "@/lib/supabase-storage";

const SUPABASE = "https://proj.supabase.co";
const PUBLIC = `${SUPABASE}/storage/v1/object/public/product-images/p/a.png`;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16]);

function okResponse(body: Uint8Array, headers: Record<string, string> = {}) {
  return new Response(body as unknown as BodyInit, { status: 200, headers });
}

describe("isPublicStorageUrl", () => {
  it("accepts public object URLs on the project host", () => {
    expect(isPublicStorageUrl(PUBLIC, SUPABASE)).toBe(true);
  });

  it("rejects look-alike hosts, other schemes, ports, credentials and non-public paths", () => {
    expect(
      isPublicStorageUrl("https://proj.supabase.co.evil.com/storage/v1/object/public/x.png", SUPABASE),
    ).toBe(false);
    expect(isPublicStorageUrl("http://proj.supabase.co/storage/v1/object/public/x.png", SUPABASE)).toBe(
      false,
    );
    expect(isPublicStorageUrl("https://proj.supabase.co:8443/storage/v1/object/public/x.png", SUPABASE)).toBe(
      false,
    );
    expect(
      isPublicStorageUrl("https://user:pw@proj.supabase.co/storage/v1/object/public/x.png", SUPABASE),
    ).toBe(false);
    expect(
      isPublicStorageUrl("https://proj.supabase.co/storage/v1/object/sign/private/x.png", SUPABASE),
    ).toBe(false);
    expect(
      isPublicStorageUrl("https://proj.supabase.co/storage/v1/object/public/../../rest/v1/x", SUPABASE),
    ).toBe(false);
    expect(isPublicStorageUrl("not a url", SUPABASE)).toBe(false);
  });
});

describe("fetchStorageImage", () => {
  it("returns the bytes and a type detected from the file itself", async () => {
    const fetchImpl = vi.fn(async () => okResponse(PNG));
    const image = await fetchStorageImage(PUBLIC, { supabaseUrl: SUPABASE, fetchImpl });
    expect(image).toMatchObject({ type: "png" });
    expect(image?.bytes.length).toBe(PNG.length);
  });

  it("refuses to fetch anything outside the public storage path, without a network call", async () => {
    const fetchImpl = vi.fn(async () => okResponse(PNG));
    const image = await fetchStorageImage(`${SUPABASE}/rest/v1/products`, {
      supabaseUrl: SUPABASE,
      fetchImpl,
    });
    expect(image).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("refuses redirects and passes redirect: error to fetch", async () => {
    const fetchImpl = vi.fn(async () => okResponse(PNG));
    await fetchStorageImage(PUBLIC, { supabaseUrl: SUPABASE, fetchImpl });
    expect((fetchImpl.mock.calls[0] as unknown[])[1]).toMatchObject({ redirect: "error" });
  });

  it("returns null for non-200 responses", async () => {
    const fetchImpl = vi.fn(async () => new Response("", { status: 404 }));
    expect(await fetchStorageImage(PUBLIC, { supabaseUrl: SUPABASE, fetchImpl })).toBeNull();
  });

  it("returns null when the declared content length is over the limit", async () => {
    const fetchImpl = vi.fn(async () =>
      okResponse(PNG, { "content-length": String(STORAGE_MAX_IMAGE_BYTES + 1) }),
    );
    expect(await fetchStorageImage(PUBLIC, { supabaseUrl: SUPABASE, fetchImpl })).toBeNull();
  });

  it("returns null when the real body is over the limit, even with no content length", async () => {
    const big = new Uint8Array(2048);
    big.set(PNG, 0);
    const fetchImpl = vi.fn(async () => okResponse(big));
    expect(await fetchStorageImage(PUBLIC, { supabaseUrl: SUPABASE, fetchImpl, maxBytes: 1024 })).toBeNull();
  });

  it("returns null for bytes that are not an allowed image format", async () => {
    const fetchImpl = vi.fn(async () => okResponse(new TextEncoder().encode("<svg></svg>")));
    expect(await fetchStorageImage(PUBLIC, { supabaseUrl: SUPABASE, fetchImpl })).toBeNull();
  });

  it("returns null on network failure or timeout instead of throwing", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("aborted");
    });
    expect(await fetchStorageImage(PUBLIC, { supabaseUrl: SUPABASE, fetchImpl })).toBeNull();
  });

  it("accepts JPEG too", async () => {
    const fetchImpl = vi.fn(async () => okResponse(JPEG));
    expect(await fetchStorageImage(PUBLIC, { supabaseUrl: SUPABASE, fetchImpl })).toMatchObject({
      type: "jpeg",
    });
  });
});
