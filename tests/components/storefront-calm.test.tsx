import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { isWhatsAppHiddenOnRoute } from "@/components/layout/WhatsAppFloat";
import { ProductPurchasePanel } from "@/components/products/ProductPurchasePanel";
import { DEFAULT_STORE_SETTINGS } from "@/lib/store-settings";
import type { Product } from "@/types/product";
import type { PreorderInfo } from "@/lib/preorder-contract";

const harness = vi.hoisted(() => ({
  addItem: vi.fn(),
  push: vi.fn(),
  verification: "verified" as string,
}));

vi.mock("@/context/CartContext", () => ({
  useCart: () => ({ addItem: harness.addItem, verification: harness.verification }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: harness.push }) }));
vi.mock("@/components/products/WishlistButton", () => ({ WishlistButton: () => null }));
vi.mock("@/components/products/ShareProductButton", () => ({ ShareProductButton: () => null }));
vi.mock("@/components/products/DeliveryEstimator", () => ({ DeliveryEstimator: () => null }));

const preOrderFulfilment: PreorderInfo = {
  fulfilmentType: "pre_order",
  preorderEnabled: true,
  minDeliveryDays: 14,
  maxDeliveryDays: 25,
  preorderMessage: "Ordered from our overseas supplier after successful payment.",
};

function product(overrides: Partial<Product> = {}): Product {
  return {
    id: "prod-1",
    slug: "camera-pro",
    name: "Camera Pro X2",
    description: "",
    brand: null,
    price_ngn: 15000,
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
    stock_quantity: 5,
    created_at: "2026-02-01T00:00:00.000Z",
    ...overrides,
  };
}

const settings = { ...DEFAULT_STORE_SETTINGS, podEnabled: true };

beforeEach(() => {
  harness.addItem.mockReset().mockResolvedValue(true);
  harness.push.mockReset();
  harness.verification = "verified";
});
afterEach(cleanup);

describe("WhatsApp float route rule", () => {
  it("is hidden on the home, shop, product and cart routes", () => {
    for (const path of ["/", "/shop", "/products/camera-pro", "/cart"]) {
      expect(isWhatsAppHiddenOnRoute(path)).toBe(true);
    }
  });

  it("stays on support and account routes", () => {
    for (const path of ["/track", "/returns", "/account/orders", "/faq"]) {
      expect(isWhatsAppHiddenOnRoute(path)).toBe(false);
    }
  });
});

describe("product page sticky purchase bar", () => {
  it("offers Add to bag and Buy now for an in-stock product, and Buy now runs the cart checkout path", async () => {
    render(<ProductPurchasePanel product={product()} checkoutEnabled storeSettings={settings} />);
    expect(screen.getAllByRole("button", { name: /add to bag/i }).length).toBeGreaterThan(0);
    const buy = screen.getByRole("button", { name: "Buy now" });
    expect((buy as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(buy);
    await vi.waitFor(() => expect(harness.push).toHaveBeenCalledWith("/checkout?plan=pay_now"));
    expect(harness.addItem).toHaveBeenCalledTimes(1);
  });

  it("labels the buy button Pre-order now and never offers Pay on Delivery for a pre-order", () => {
    render(
      <ProductPurchasePanel
        product={product({ fulfilment: preOrderFulfilment, stock_quantity: 0 })}
        checkoutEnabled
        storeSettings={settings}
      />,
    );
    expect(screen.getByRole("button", { name: "Pre-order now" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Buy now" })).toBeNull();
    expect(screen.queryByText(/Pay on Delivery/)).toBeNull();
  });

  it("keeps the WhatsApp link as a small help line, not a purchase button", () => {
    render(<ProductPurchasePanel product={product()} checkoutEnabled storeSettings={settings} />);
    expect(screen.queryByRole("button", { name: /whatsapp/i })).toBeNull();
    const help = screen.getByRole("link", { name: /chat with nextvo on whatsapp/i });
    expect(help.getAttribute("href")).toMatch(/^https:\/\/wa\.me\//);
  });

  it("does not add to the bag from Buy now when checkout is unavailable", () => {
    harness.verification = "checking";
    render(<ProductPurchasePanel product={product()} checkoutEnabled storeSettings={settings} />);
    const buy = screen.getByRole("button", { name: "Buy now" }) as HTMLButtonElement;
    expect(buy.disabled).toBe(true);
    fireEvent.click(buy);
    expect(harness.addItem).not.toHaveBeenCalled();
  });
});

describe("stock progress bar", () => {
  it("renders for in-stock items with the low-stock state at 5 or fewer", () => {
    const { container, unmount } = render(
      <ProductPurchasePanel
        product={product({ stock_quantity: 3 })}
        checkoutEnabled
        storeSettings={settings}
      />,
    );
    expect(container.querySelector(".stock-bar-fill.is-low")).not.toBeNull();
    unmount();
  });

  it("shows the per-order limit, not a stock count, for pre-orders", () => {
    const { container } = render(
      <ProductPurchasePanel
        product={product({ fulfilment: preOrderFulfilment, stock_quantity: 0 })}
        checkoutEnabled
        storeSettings={settings}
      />,
    );
    expect(container.querySelector(".stock-bar-label")?.textContent).toMatch(/Up to 20 per order/);
    expect(container.querySelector(".stock-bar")?.textContent ?? "").not.toMatch(/left/);
  });
});

describe("buy now when checkout is closed", () => {
  it("stays enabled and leads to /checkout, which explains the closed state", async () => {
    harness.addItem.mockClear();
    render(<ProductPurchasePanel product={product()} checkoutEnabled={false} storeSettings={settings} />);
    const buy = screen.getByRole("button", { name: "Buy now" }) as HTMLButtonElement;
    expect(buy.disabled).toBe(false);
    fireEvent.click(buy);
    await vi.waitFor(() => expect(harness.push).toHaveBeenCalledWith("/checkout?plan=pay_now"));
  });
});

describe("header", () => {
  it("does not carry a saved-items (wishlist) link in the header", async () => {
    const { readFileSync } = await import("node:fs");
    const header = readFileSync("src/components/layout/Header.tsx", "utf8");
    expect(header).not.toMatch(/view=saved/);
    expect(header).toMatch(/CameraSearchButton/);
  });
});
