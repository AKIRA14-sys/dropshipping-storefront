import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ProductCard } from "@/components/products/ProductCard";
import { AddToCartButton } from "@/components/products/AddToCartButton";
import type { Product, ProductVariant } from "@/types/product";
import type { PreorderInfo } from "@/lib/preorder-contract";
import { PRE_ORDER_FALLBACK_MESSAGE, PRE_ORDER_PRODUCT_PAGE_COPY } from "@/lib/preorder-contract";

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

const preOrderFulfilment: PreorderInfo = {
  fulfilmentType: "pre_order",
  preorderEnabled: true,
  minDeliveryDays: 14,
  maxDeliveryDays: 25,
  preorderMessage: "Ordered from our overseas supplier after successful payment.",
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

describe("pre-order product display", () => {
  it("shows a Pre-order badge instead of an out-of-stock badge", () => {
    render(<ProductCard product={createProduct({ fulfilment: preOrderFulfilment, stock_quantity: 0 })} />);
    expect(screen.getByText("Pre-order")).not.toBeNull();
    expect(screen.queryByText("Out of stock")).toBeNull();
  });

  it("keeps the long pre-order disclosure off the card (it lives on the product page)", () => {
    render(<ProductCard product={createProduct({ fulfilment: preOrderFulfilment, stock_quantity: 0 })} />);
    expect(screen.queryByText(/Ships from overseas/)).toBeNull();
    expect(screen.queryByText(/Estimated delivery: 14–25 days/)).toBeNull();
  });

  it("does not advertise a blocked pre-order as purchasable", () => {
    render(
      <ProductCard
        product={createProduct({
          fulfilment: { ...preOrderFulfilment, preorderEnabled: false },
        })}
      />,
    );
    expect(screen.queryByText("Pre-order")).toBeNull();
  });

  it("keeps the in-stock presentation for regular products", () => {
    render(<ProductCard product={createProduct({ stock_quantity: 0 })} />);
    expect(screen.queryByText("Pre-order")).toBeNull();
    expect(screen.getAllByText("Out of stock").length).toBeGreaterThanOrEqual(1);
  });
});

describe("pre-order purchase controls", () => {
  it("automatically labels an enabled purchase button Pre-Order Now at zero stock", async () => {
    cartMock.addItem.mockResolvedValue(true);
    render(
      <AddToCartButton
        product={createProduct({ fulfilment: preOrderFulfilment, stock_quantity: 0 })}
        selectedVariant={{ ...variant, stock_quantity: 0 }}
      />,
    );
    const control = screen.getAllByRole("button", { name: /pre-order now/i })[0];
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
      />,
    );
    expect(screen.queryByRole("button", { name: /pre-order now/i })).toBeNull();
    expect(screen.getByRole("link", { name: /choose options/i })).not.toBeNull();
    expect(cartMock.addItem).not.toHaveBeenCalled();
  });

  it("blocks purchase and explains itself when pre-order is unavailable", () => {
    render(
      <AddToCartButton
        product={createProduct({
          fulfilment: { ...preOrderFulfilment, preorderEnabled: false },
          variants: [variant],
        })}
        selectedVariant={variant}
      />,
    );
    const control = screen.getByRole("button", { name: /pre-order is not available/i });
    expect((control as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(control);
    expect(cartMock.addItem).not.toHaveBeenCalled();
  });
});

describe("pre-order PDP experience", () => {
  it("shows configured estimates, disclosures, message, and Pre-Order Now action", async () => {
    const { ProductPurchasePanel } = await import("@/components/products/ProductPurchasePanel");
    render(
      <ProductPurchasePanel product={createProduct({ fulfilment: preOrderFulfilment, stock_quantity: 0 })} />,
    );
    expect(screen.getByText("PRE-ORDER")).not.toBeNull();
    expect(screen.getByText("Ships from Overseas")).not.toBeNull();
    expect(screen.getByText("Available for Pre-Order")).not.toBeNull();
    expect(screen.getByText("Estimated delivery: 14–25 days.")).not.toBeNull();
    expect(screen.getByText(/Estimated delivery: \d{1,2} \w+ – \d{1,2} \w+/)).not.toBeNull();
    expect(screen.getByText(/\(estimate, not a guaranteed date\)/)).not.toBeNull();
    expect(screen.getByText(preOrderFulfilment.preorderMessage)).not.toBeNull();
    expect(screen.getByText(/Overseas shipping is included in the displayed product price/)).not.toBeNull();
    expect(screen.getByText(/local delivery fee is payable separately/)).not.toBeNull();
    expect(screen.getByText(/Payment is required to place a pre-order/)).not.toBeNull();
    expect(screen.getByText(PRE_ORDER_PRODUCT_PAGE_COPY.sourcing)).not.toBeNull();
    expect(screen.getByText(PRE_ORDER_PRODUCT_PAGE_COPY.shipping)).not.toBeNull();
    expect(screen.getByText(PRE_ORDER_PRODUCT_PAGE_COPY.localDelivery)).not.toBeNull();
    expect(screen.getByText(PRE_ORDER_PRODUCT_PAGE_COPY.market)).not.toBeNull();
    expect(screen.getAllByRole("button", { name: /pre-order now/i })[0]).not.toBeNull();
    expect(screen.queryByText(/in stock/i)).toBeNull();
  });

  it("uses the standard fallback message when Admin has not configured one", async () => {
    const { ProductPurchasePanel } = await import("@/components/products/ProductPurchasePanel");
    render(
      <ProductPurchasePanel
        product={createProduct({
          fulfilment: {
            ...preOrderFulfilment,
            minDeliveryDays: 10,
            maxDeliveryDays: 20,
            preorderMessage: "",
          },
          stock_quantity: 0,
        })}
      />,
    );
    expect(screen.getByText(PRE_ORDER_FALLBACK_MESSAGE)).not.toBeNull();
    expect(screen.getByText("Estimated delivery: 10–20 days.")).not.toBeNull();
  });

  it("blocks the purchase panel when pre-order configuration is unavailable", async () => {
    const { ProductPurchasePanel } = await import("@/components/products/ProductPurchasePanel");
    render(
      <ProductPurchasePanel
        product={createProduct({
          fulfilment: { ...preOrderFulfilment, preorderEnabled: false },
          stock_quantity: 0,
        })}
      />,
    );
    expect(screen.queryByText(/ships from overseas/i)).toBeNull();
    expect(screen.getAllByText(/pre-order is currently unavailable/i).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: /pre-order now/i })).toBeNull();
    expect(cartMock.addItem).not.toHaveBeenCalled();
  });
});

describe("mixed-cart fulfilment display", () => {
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
