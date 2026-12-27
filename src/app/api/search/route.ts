import { NextResponse } from "next/server";
import { getCatalog, searchCatalogProductsWithState } from "@/lib/products";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" } as const;

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams.get("q")?.trim() ?? "";
  if (query.length > 120) {
    return NextResponse.json({ error: "Search query is too long" }, { status: 400, headers: NO_STORE });
  }

  try {
    // An empty query is the browse-all state. A non-empty query uses only the
    // search service; a separate catalogue failure cannot overwrite its rows.
    const result = query ? await searchCatalogProductsWithState(query, 200) : await getCatalog();
    if (result.state === "unavailable" || result.state === "not-configured") {
      return NextResponse.json(
        { error: "Products are temporarily unavailable" },
        { status: 503, headers: NO_STORE },
      );
    }
    return NextResponse.json({ products: result.products, state: result.state }, { headers: NO_STORE });
  } catch {
    return NextResponse.json(
      { error: "Products are temporarily unavailable" },
      { status: 503, headers: NO_STORE },
    );
  }
}
