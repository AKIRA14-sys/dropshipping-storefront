import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { afterEach } from "vitest";
import { ProductCard } from "@/components/products/ProductCard";
import { AddToCartButton } from "@/components/products/AddToCartButton";
import type { Product, ProductVariant } from "@/types/product";
import type { ProductFulfilment } from "@/lib/preorder-contract";
import { PRE_ORDER_FALLBACK_MESSAGE } from "@/lib/preorder-contract";

const cartMock = vi.hoisted(() => ({
  addItem: vi.fn(),
  verification: "verified" as string,
}));

vi.mock("@/context/CartContext", () => ({
  useCart: () => ({
    addItem: cartMock.addItem,
    verification: cartMock.verification,
  }),
}));

vi.mock("@/components/products/WishlistButton", () => ({ WishlistButton: () => null }));
vi.mock("@/components/products/QuickViewModal", () => ({ QuickViewButton: () => null }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const preOrderFulfilment: ProductFulfilment = {
  type: "PRE_ORDER",
  preOrder: {
    enabled: true,
    estimateMinDays: 14,
    estimateMaxDays: 25,
    message: "Ordered from our overseas supplier after successful payment.",
  },
};

function createProduct(overrides: Partial<Product> = {}): Product {
  return {
    id: "prod-1",
    slug: "camera-pro",
    name: "Camera Pro X2",
    description: "",
    brand: null,
    price_ngn: 150000,
    compare_at_price_ngn: null,
    currency_code: "NGN",
    category_id: "cat-1",
    category_slug: "electronics",
    category_name: "Electronics",
    subcategory_id: null,
    subcategory_slug: null,
    subcategory_name: null,
    image_url: null,
    images: [],
    variants: [],
    attributes: {},
    search_terms: [],
    featured: false,
    is_new_arrival: false,
    stock_quantity: 0,
    created_at: "2026-02-01T00:00:00.000Z",
    ...overrides,
  };
}

const variant: ProductVariant = {
  id: "v-1",
  label: "Black",
  sku: null,
  options: { colour: "Black" },
  price_ngn: 150000,
  stock_quantity: 0,
};

afterEach(cleanup);
beforeEach(() => {
  cartMock.addItem.mockReset();
  cartMock.verification = "verified";
});

describe("pre-order product display (Part 2.1)", () => {
  it("shows a PRE-ORDER badge instead of an out-of-stock badge", () => {
    render(<ProductCard product={createProduct({ fulfilment: preOrderFulfilment, stock_quantity: 0 })} />);
    expect(screen.getByText("PRE-ORDER")).not.toBeNull();
    expect(screen.queryByText("Out of stock")).toBeNull();
  });

  it("does not advertise pre-order when the configuration is blocked", () => {
    render(
      <ProductCard product={createProduct({ fulfilment: preOrderFulfilment, preOrderBlocked: true })} />,
    );
    expect(screen.queryByText("PRE-ORDER")).toBeNull();
  });

  it("keeps the in-stock presentation for regular products", () => {
    render(<ProductCard product={createProduct({ stock_quantity: 0 })} />);
    expect(screen.queryByText("PRE-ORDER")).toBeNull();
    // Stock badge (image corner) + disabled out-of-stock control on the card
    expect(screen.getAllByText("Out of stock").length).toBeGreaterThanOrEqual(1);
  });
});

describe("pre-order purchase controls (Part 2.2)", () => {
  it("offers Pre-Order Now even when physical stock is zero", async () => {
    cartMock.addItem.mockResolvedValue(true);
    render(
      <AddToCartButton
        product={createProduct({ fulfilment: preOrderFulfilment, stock_quantity: 0 })}
        selectedVariant={{ ...variant, stock_quantity: 0 }}
        actionLabel="Pre-Order Now"
      />,
    );
    const control = screen.getByRole("button", { name: /pre-order now/i });
    expect((control as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(control);
    expect(cartMock.addItem).toHaveBeenCalledTimes(1);
  });

  it("still requires a valid variant selection before pre-ordering", () => {
    render(
      <AddToCartButton
        product={createProduct({
          fulfilment: preOrderFulfilment,
          stock_quantity: 0,
          variants: [variant],
        })}
        actionLabel="Pre-Order Now"
      />,
    );
    // Required selection preserved: no add control without a chosen option
    expect(screen.queryByRole("button", { name: /pre-order now/i })).toBeNull();
    expect(screen.getByRole("link", { name: /choose options/i })).not.toBeNull();
    expect(cartMock.addItem).not.toHaveBeenCalled();
  });

  it("blocks purchase and explains itself when pre-order is unavailable", () => {
    render(
      <AddToCartButton
        product={createProduct({
          fulfilment: preOrderFulfilment,
          preOrderBlocked: true,
          variants: [variant],
        })}
        selectedVariant={variant}
        actionLabel="Pre-Order Now"
      />,
    );
    const control = screen.getByRole("button", { name: /pre-order is not available/i });
    expect((control as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(control);
    expect(cartMock.addItem).not.toHaveBeenCalled();
  });
});

describe("pre-order PDP experience (Part 2.2b)", () => {
  it("shows the pre-order banner, dynamic date range, message and Pre-Order Now action", async () => {
    const { ProductPurchasePanel } = await import("@/components/products/ProductPurchasePanel");
    render(
      <ProductPurchasePanel product={createProduct({ fulfilment: preOrderFulfilment, stock_quantity: 0 })} />,
    );
    expect(screen.getByText("PRE-ORDER")).not.toBeNull();
    expect(screen.getByText("Ships from Overseas")).not.toBeNull();
    expect(screen.getByText("Available for Pre-Order")).not.toBeNull();
    expect(screen.getByText(/Delivery Estimate: 14–25 Days/)).not.toBeNull();
    // Dynamic range computed from purchase date + product config, labelled as an estimate
    expect(screen.getByText(/Estimated delivery: \d{1,2} \w+ – \d{1,2} \w+/)).not.toBeNull();
    expect(screen.getByText(/\(estimate, not a guaranteed date\)/)).not.toBeNull();
    // Admin-configured message (or the standard fallback)
    expect(screen.getByText("Ordered from our overseas supplier after successful payment.")).not.toBeNull();
    expect(screen.getByRole("button", { name: /pre-order now/i })).not.toBeNull();
    // Never advertised as locally in stock
    expect(screen.queryByText(/in stock/i)).toBeNull();
  });

  it("uses the standard fallback message when Admin has not configured one", async () => {
    const { ProductPurchasePanel } = await import("@/components/products/ProductPurchasePanel");
    render(
      <ProductPurchasePanel
        product={createProduct({
          fulfilment: {
            type: "PRE_ORDER",
            preOrder: { enabled: true, estimateMinDays: 10, estimateMaxDays: 20, message: "" },
          },
          stock_quantity: 0,
        })}
      />,
    );
    expect(screen.getByText(PRE_ORDER_FALLBACK_MESSAGE)).not.toBeNull();
  });

  it("blocks the purchase panel when pre-order configuration is unavailable", async () => {
    const { ProductPurchasePanel } = await import("@/components/products/ProductPurchasePanel");
    render(
      <ProductPurchasePanel
        product={createProduct({
          fulfilment: preOrderFulfilment,
          preOrderBlocked: true,
          stock_quantity: 0,
        })}
      />,
    );
    expect(screen.queryByText(/ships from overseas/i)).toBeNull();
    expect(screen.getByText(/pre-order is currently unavailable/i)).not.toBeNull();
    expect(screen.queryByRole("button", { name: /pre-order now/i })).toBeNull();
    expect(cartMock.addItem).not.toHaveBeenCalled();
  });
});

describe("mixed-cart fulfilment display (Part 2.3)", () => {
  function makeLine(overrides: Partial<Product> = {}, quantity = 1) {
    const product = createProduct(overrides);
    return {
      product,
      quantity,
      variantId: null,
      variantKey: "default",
      variantLabel: null,
      options: [],
    };
  }

  it("labels each pre-order line with its fulfilment type and estimate", async () => {
    const { CartItem } = await import("@/components/cart/CartItem");
    render(
      <CartItem
        line={makeLine({ fulfilment: preOrderFulfilment, stock_quantity: 0 })}
        onChangeQuantity={() => {}}
        onRemove={() => {}}
      />,
    );
    expect(screen.getByText(/pre-order · ships from overseas/i)).not.toBeNull();
    expect(screen.getByText(/estimated delivery: 14–25 days/i)).not.toBeNull();
  });

  it("keeps in-stock lines free of pre-order labels", async () => {
    const { CartItem } = await import("@/components/cart/CartItem");
    render(
      <CartItem line={makeLine({ stock_quantity: 5 })} onChangeQuantity={() => {}} onRemove={() => {}} />,
    );
    expect(screen.queryByText(/pre-order/i)).toBeNull();
    expect(screen.queryByText(/ships from overseas/i)).toBeNull();
  });

  it("explains that mixed carts may arrive separately", async () => {
    const { FulfilmentNotice } = await import("@/components/cart/FulfilmentNotice");
    render(
      <FulfilmentNotice
        lines={[
          makeLine({ stock_quantity: 5 }),
          makeLine({ fulfilment: preOrderFulfilment, stock_quantity: 0 }),
        ]}
      />,
    );
    expect(screen.getByText(/may arrive separately/i)).not.toBeNull();
    expect(screen.getByText(/in-stock items ship independently/i)).not.toBeNull();
  });

  it("stays quiet for single-type carts", async () => {
    const { FulfilmentNotice } = await import("@/components/cart/FulfilmentNotice");
    const { container } = render(
      <FulfilmentNotice lines={[makeLine({ fulfilment: preOrderFulfilment, stock_quantity: 0 })]} />,
    );
    expect(container.textContent ?? "").toBe("");
  });
});
