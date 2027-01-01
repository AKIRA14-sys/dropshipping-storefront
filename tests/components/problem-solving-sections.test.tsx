import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { Product } from "@/types/product";

const mocks = vi.hoisted(() => ({ getProblemSolvingFinds: vi.fn() }));
vi.mock("@/lib/products", () => ({ getProblemSolvingFinds: mocks.getProblemSolvingFinds }));
vi.mock("@/components/products/ProductGrid", () => ({
  ProductGrid: ({ products }: { products: Product[] }) => (
    <ul aria-label="grid">
      {products.map((p) => (
        <li key={p.id}>{p.name}</li>
      ))}
    </ul>
  ),
}));

import { ProblemSolvingSection } from "@/components/home/ProblemSolvingSection";
import ProblemSolvingPage from "@/app/problem-solving/page";

function product(id: string, name: string): Product {
  return { id, name, slug: id, is_problem_solving: true } as unknown as Product;
}

afterEach(() => {
  cleanup();
  mocks.getProblemSolvingFinds.mockReset();
});

describe("homepage Problem-Solving section", () => {
  it("shows products and the full-collection link when products are assigned", () => {
    render(<ProblemSolvingSection products={[product("a", "Cool Peeler")]} error={false} />);
    expect(screen.getByRole("heading", { name: "Problem-Solving Finds" })).not.toBeNull();
    expect(screen.getByText("Cool Peeler")).not.toBeNull();
    expect(screen.getByRole("link", { name: /Explore all Problem-Solving Finds/ }).getAttribute("href")).toBe(
      "/problem-solving",
    );
    expect(screen.getByText("Clever products. Everyday problems. Smarter solutions.")).not.toBeNull();
  });

  it("shows an empty state when no products are assigned", () => {
    render(<ProblemSolvingSection products={[]} error={false} />);
    expect(screen.getByText("No Problem-Solving Finds yet.")).not.toBeNull();
  });

  it("renders nothing on error, so shoppers never see a failure message on the homepage", () => {
    const { container } = render(<ProblemSolvingSection products={[]} error={true} />);
    expect(container.innerHTML).toBe("");
  });
});

describe("/problem-solving collection page", () => {
  it("excludes unmarked products and keeps the filter chips, with the active subcategory marked", async () => {
    // The loader is the only source; the page must pass the subcategory straight through.
    mocks.getProblemSolvingFinds.mockResolvedValue({
      products: [product("d", "Daily Gadget")],
      error: false,
    });
    const element = await ProblemSolvingPage({ searchParams: Promise.resolve({ sub: "daily-convenience" }) });
    render(element);
    expect(mocks.getProblemSolvingFinds).toHaveBeenCalledWith({
      limit: 96,
      subcategorySlug: "daily-convenience",
    });
    expect(screen.getByText("Daily Gadget")).not.toBeNull();
    const active = screen.getByRole("link", { name: "Daily Convenience" });
    expect(active.getAttribute("aria-current")).toBe("page");
    expect(
      screen.getByRole("link", { name: "All Problem-Solving Finds" }).getAttribute("aria-current"),
    ).toBeNull();
  });

  it("ignores an unknown ?sub value and shows the full collection", async () => {
    mocks.getProblemSolvingFinds.mockResolvedValue({ products: [], error: false });
    const element = await ProblemSolvingPage({
      searchParams: Promise.resolve({ sub: "bluetooth-speakers" }),
    });
    render(element);
    expect(mocks.getProblemSolvingFinds).toHaveBeenCalledWith({ limit: 96, subcategorySlug: null });
    expect(screen.getByText("No Problem-Solving Finds yet.")).not.toBeNull();
  });

  it("shows an honest error state instead of an empty list when the classification is unavailable", async () => {
    mocks.getProblemSolvingFinds.mockResolvedValue({ products: [], error: true });
    const element = await ProblemSolvingPage({ searchParams: Promise.resolve({}) });
    render(element);
    expect(screen.getByText("Problem-Solving Finds are not available right now.")).not.toBeNull();
  });
});
