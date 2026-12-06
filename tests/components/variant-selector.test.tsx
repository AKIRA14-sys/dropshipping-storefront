import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VariantSelector } from "@/components/products/VariantSelector";
import type { Product, ProductVariant } from "@/types/product";

afterEach(cleanup);

let n = 0;
function variant(options: Record<string, string>, stock = 5, price: number | null = null): ProductVariant {
  n += 1;
  return {
    id: `v${n}`,
    label: Object.values(options).join(" / "),
    sku: null,
    options,
    price_ngn: price,
    stock_quantity: stock,
  };
}

const sneakers: Product = {
  id: "p1",
  slug: "sneakers",
  name: "Men's Casual Sneakers",
  description: "",
  brand: null,
  price_ngn: 18000,
  compare_at_price_ngn: null,
  currency_code: "NGN",
  category_id: "c1",
  category_slug: "fashion",
  category_name: "Fashion",
  subcategory_id: null,
  subcategory_slug: null,
  subcategory_name: null,
  image_url: null,
  images: [],
  variants: [variant({ colour: "Black", size: "42" }, 8), variant({ colour: "White", size: "42" }, 0)],
  attributes: {},
  search_terms: [],
  featured: false,
  is_new_arrival: false,
  stock_quantity: 0,
  created_at: "2026-01-01T00:00:00.000Z",
};

describe("VariantSelector", () => {
  it("renders a radio group per option with readable labels", () => {
    render(<VariantSelector product={sneakers} options={{}} onChange={() => {}} />);
    expect(screen.getByRole("radiogroup", { name: "Colour" })).toBeTruthy();
    expect(screen.getByRole("radiogroup", { name: "Size" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Black" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "42" })).toBeTruthy();
  });

  it("reports the clicked value back to the parent", () => {
    const onChange = vi.fn();
    render(<VariantSelector product={sneakers} options={{}} onChange={onChange} />);
    fireEvent.click(screen.getByRole("radio", { name: "Black" }));
    expect(onChange).toHaveBeenCalledWith({ colour: "Black" });
  });

  it("marks the selected value with aria-checked", () => {
    render(
      <VariantSelector product={sneakers} options={{ colour: "Black", size: "42" }} onChange={() => {}} />,
    );
    expect(screen.getByRole("radio", { name: "Black" }).getAttribute("aria-checked")).toBe("true");
    // Sold-out options announce themselves to screen readers.
    expect(screen.getByRole("radio", { name: "White (unavailable)" }).getAttribute("aria-checked")).toBe(
      "false",
    );
  });

  it("disables a value whose every combination is sold out", () => {
    // White only exists in size 42, which is zero stock.
    render(<VariantSelector product={sneakers} options={{}} onChange={() => {}} />);
    const white = screen.getByRole("radio", { name: /White/ });
    expect((white as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("radio", { name: "Black" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("flags the missing group but leaves it selectable", () => {
    render(<VariantSelector product={sneakers} options={{}} onChange={() => {}} invalidKeys={["size"]} />);
    expect(screen.getByRole("alert").textContent).toBe("Please select a size.");
    // Still clickable so the customer can fix it.
    expect((screen.getByRole("radio", { name: "42" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("renders nothing for a product with no variants", () => {
    const plain = { ...sneakers, variants: [] };
    const { container } = render(<VariantSelector product={plain} options={{}} onChange={() => {}} />);
    expect(container.firstChild).toBeNull();
  });

  it("exposes simple variants (label-only) as a single group", () => {
    const simple: Product = {
      ...sneakers,
      variants: [
        { id: "s1", label: "Small pack", sku: "PK-S", options: {}, price_ngn: null, stock_quantity: 3 },
        { id: "s2", label: "Large pack", sku: "PK-L", options: {}, price_ngn: null, stock_quantity: 0 },
      ],
    };
    const onSimple = vi.fn();
    render(
      <VariantSelector product={simple} options={{}} onChange={() => {}} onSimpleVariantChange={onSimple} />,
    );
    fireEvent.click(screen.getByRole("radio", { name: /Small pack/ }));
    expect(onSimple).toHaveBeenCalledWith("s1");
    expect((screen.getByRole("radio", { name: /Large pack/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});
