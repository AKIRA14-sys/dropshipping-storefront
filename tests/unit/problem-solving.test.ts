import { describe, expect, it, vi } from "vitest";
import {
  filterProblemSolvingProducts,
  parseProblemSolvingSubcategory,
  PROBLEM_SOLVING_SUBCATEGORIES,
  problemSolvingHref,
  readProblemSolvingFields,
} from "@/lib/problem-solving";
import { isAllowedPublicMediaUrl, productVideoMime, readProductVideoFields } from "@/lib/product-video";
import { mapProduct } from "@/lib/product-mapper";
import { buildProductSearchText } from "@/lib/product-search";
import { classificationGroupForError, mapRows } from "@/lib/products";
import type { Product } from "@/types/product";

const SUPABASE = "https://proj.supabase.co";
const storage = (path: string) => `${SUPABASE}/storage/v1/object/public/${path}`;

function row(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "p-1",
    slug: "speaker",
    name: "Portable Speaker",
    description: "Loud",
    brand: "Acme",
    price_ngn: 15000,
    compare_at_price_ngn: null,
    currency_code: "NGN",
    category_id: "cat-audio",
    subcategory_id: "sub-bt",
    image_url: storage("p/speaker.jpg"),
    stock_quantity: 4,
    featured: false,
    is_new_arrival: false,
    active: true,
    attributes: {},
    search_terms: [],
    created_at: "2026-02-01T00:00:00.000Z",
    categories: { slug: "electronics", name: "Electronics & Gadgets", active: true },
    subcategories: { slug: "bluetooth-speakers", name: "Bluetooth Speakers", active: true },
    product_images: [],
    product_variants: [],
    ...overrides,
  };
}

function product(overrides: Partial<Product> = {}): Product {
  return {
    ...(mapProduct(row()) as Product),
    ...overrides,
  };
}

describe("Problem-Solving classification", () => {
  it("has the six approved subcategories with exact labels", () => {
    expect(PROBLEM_SOLVING_SUBCATEGORIES.map((s) => s.name)).toEqual([
      "Personal Care Solutions",
      "Kitchen & Food Solutions",
      "Home & Cleaning Solutions",
      "Smart Tech Solutions",
      "Daily Convenience",
      "Travel & Outdoor Solutions",
    ]);
  });

  it("reads only an explicit boolean true as marked, and ignores unknown subcategories", () => {
    expect(readProblemSolvingFields({ is_problem_solving: "true" }).is_problem_solving).toBe(false);
    expect(readProblemSolvingFields({ is_problem_solving: null }).is_problem_solving).toBe(false);
    expect(
      readProblemSolvingFields({ is_problem_solving: true, problem_solving_subcategory_slug: "nope" }),
    ).toEqual({
      is_problem_solving: true,
      problem_solving_subcategory_slug: null,
      problem_solving_subcategory_name: null,
    });
    expect(
      readProblemSolvingFields({
        is_problem_solving: true,
        problem_solving_subcategory_slug: "daily-convenience",
      }),
    ).toMatchObject({ problem_solving_subcategory_name: "Daily Convenience" });
  });

  it("9. a Problem-Solving product keeps its normal category and subcategory", () => {
    const mapped = mapProduct(
      row({ is_problem_solving: true, problem_solving_subcategory_slug: "daily-convenience" }),
    ) as Product;
    expect(mapped.is_problem_solving).toBe(true);
    expect(mapped.category_name).toBe("Electronics & Gadgets");
    expect(mapped.subcategory_name).toBe("Bluetooth Speakers");
    expect(mapped.problem_solving_subcategory_name).toBe("Daily Convenience");
  });

  it("6. legacy rows without any classification fields map as not marked", () => {
    const mapped = mapProduct(row()) as Product;
    expect(mapped.is_problem_solving).toBe(false);
    expect(mapped.problem_solving_subcategory_slug).toBeNull();
    expect(mapped.product_video_url).toBeNull();
    expect(mapped.name).toBe("Portable Speaker");
  });

  it("7. the collection excludes products that are not marked", () => {
    const marked = product({
      id: "a",
      is_problem_solving: true,
      problem_solving_subcategory_slug: "daily-convenience",
    });
    const plain = product({ id: "b", is_problem_solving: false });
    const absent = product({ id: "c" });
    delete absent.is_problem_solving;
    const ids = filterProblemSolvingProducts([marked, plain, absent]).map((p) => p.id);
    expect(ids).toEqual(["a"]);
  });

  it("8. subcategory filters match only the chosen Problem-Solving slug, not normal subcategories", () => {
    const smart = product({
      id: "s",
      is_problem_solving: true,
      problem_solving_subcategory_slug: "smart-tech-solutions",
      subcategory_slug: "bluetooth-speakers",
    });
    const daily = product({
      id: "d",
      is_problem_solving: true,
      problem_solving_subcategory_slug: "daily-convenience",
    });
    expect(filterProblemSolvingProducts([smart, daily], "smart-tech-solutions").map((p) => p.id)).toEqual([
      "s",
    ]);
    expect(filterProblemSolvingProducts([smart, daily], "daily-convenience").map((p) => p.id)).toEqual(["d"]);
    expect(parseProblemSolvingSubcategory("Daily-Convenience")).toBe("daily-convenience");
    expect(parseProblemSolvingSubcategory("bluetooth-speakers")).toBeNull();
    expect(problemSolvingHref("daily-convenience")).toBe("/problem-solving?sub=daily-convenience");
  });

  it("search text includes Problem-Solving labels only for marked products", () => {
    const marked = product({
      is_problem_solving: true,
      problem_solving_subcategory_name: "Daily Convenience",
    });
    const plain = product({ is_problem_solving: false });
    expect(buildProductSearchText(marked)).toContain("daily convenience");
    expect(buildProductSearchText(plain)).not.toContain("daily convenience");
    expect(buildProductSearchText(plain)).not.toContain("problem solving");
  });

  it("classifies missing-column errors so only that group is dropped", () => {
    expect(
      classificationGroupForError({
        code: "42703",
        message: "column products.is_problem_solving does not exist",
      }),
    ).toBe("problemSolving");
    expect(
      classificationGroupForError({
        code: "PGRST204",
        message: "Could not find the 'product_video_url' column of 'products' in the schema cache",
      }),
    ).toBe("video");
    expect(
      classificationGroupForError({ code: "42501", message: "permission denied for table products" }),
    ).toBeNull();
    expect(
      classificationGroupForError({
        code: "42703",
        message: "column products.preorder_message does not exist",
      }),
    ).toBeNull();
  });

  it("detects quoted and schema-cache variants of missing classification columns, not permission errors", () => {
    expect(
      classificationGroupForError({
        code: "42703",
        message: 'column "problem_solving_subcategory_slug" does not exist',
      }),
    ).toBe("problemSolving");
    expect(
      classificationGroupForError({
        code: "PGRST204",
        message: "Could not find the 'is_problem_solving' column of 'products' in the schema cache",
      }),
    ).toBe("problemSolving");
    expect(
      classificationGroupForError({
        code: "42501",
        message: "permission denied for column is_problem_solving",
      }),
    ).toBeNull();
  });

  it("mapRows keeps legacy rows and marked rows together", () => {
    const rows = mapRows([row(), row({ id: "p-2", slug: "x", is_problem_solving: true })]);
    expect(rows).toHaveLength(2);
    expect(rows.map((p) => p.is_problem_solving)).toEqual([false, true]);
  });
});

describe("product video", () => {
  const supabase = SUPABASE;

  it("accepts an approved https storage video with a matching MIME type from its extension", () => {
    const fields = readProductVideoFields(
      {
        product_video_approved: true,
        product_video_url: storage("v/demo.webm"),
        product_video_poster_url: storage("v/poster.jpg"),
        product_video_title: "  How it works  ",
      },
      supabase,
    );
    expect(fields).toEqual({
      product_video_url: storage("v/demo.webm"),
      product_video_poster_url: storage("v/poster.jpg"),
      product_video_title: "How it works",
    });
    expect(productVideoMime(storage("v/demo.webm"))).toBe("video/webm");
    expect(productVideoMime(storage("v/demo.mp4"))).toBe("video/mp4");
    expect(productVideoMime(storage("v/demo.mov"))).toBeNull();
  });

  it("11. an unapproved, off-host, http, or unsupported video yields nothing and does not throw", () => {
    const empty = { product_video_url: null, product_video_poster_url: null, product_video_title: null };
    expect(
      readProductVideoFields(
        { product_video_approved: false, product_video_url: storage("v/a.mp4") },
        supabase,
      ),
    ).toEqual(empty);
    expect(
      readProductVideoFields(
        { product_video_approved: true, product_video_url: "https://evil.example/a.mp4" },
        supabase,
      ),
    ).toEqual(empty);
    expect(
      readProductVideoFields(
        {
          product_video_approved: true,
          product_video_url: `http://proj.supabase.co/storage/v1/object/public/a.mp4`,
        },
        supabase,
      ),
    ).toEqual(empty);
    expect(
      readProductVideoFields(
        { product_video_approved: true, product_video_url: storage("v/a.avi") },
        supabase,
      ),
    ).toEqual(empty);
    expect(readProductVideoFields({}, supabase)).toEqual(empty);
    expect(isAllowedPublicMediaUrl(storage("v/a.mp4"), supabase)).toBe(true);
    expect(isAllowedPublicMediaUrl(`${SUPABASE}/storage/v1/object/private/a.mp4`, supabase)).toBe(false);
  });

  it("11b. a product with an invalid video still maps normally", () => {
    const mapped = mapProduct(
      row({ product_video_approved: true, product_video_url: "javascript:alert(1)" }),
    ) as Product;
    expect(mapped.name).toBe("Portable Speaker");
    expect(mapped.product_video_url).toBeNull();
  });

  it("uses the env default host when none is passed", () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", SUPABASE);
    expect(isAllowedPublicMediaUrl(storage("v/a.mp4"))).toBe(true);
    vi.unstubAllEnvs();
  });
});
