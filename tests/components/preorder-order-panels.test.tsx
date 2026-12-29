import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";

const authState = vi.hoisted(() => ({
  client: null as unknown,
}));

vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ client: authState.client, user: { id: "user-1" } }),
}));

const historyRow = {
  fulfilment_type: "pre_order",
  fulfilment_status: "waiting_for_supplier",
  fulfilment_history: [
    { status: "pre_order_confirmed", at: "2026-12-12T10:05:00Z" },
    { status: "waiting_for_supplier", at: "2026-12-13T08:00:00Z" },
  ],
  estimated_delivery_start: "2027-01-01",
  estimated_delivery_end: "2027-01-12",
  preorder_message: "Ordered from our overseas supplier after successful payment.",
};

afterEach(cleanup);
beforeEach(() => {
  authState.client = null;
});

describe("fulfilment timeline from real status history (Part 3.1)", () => {
  it("renders the full real status timeline with the current step marked", async () => {
    const { FulfilmentTimeline } = await import("@/components/account/FulfilmentTimeline");
    render(<FulfilmentTimeline item={historyRow} />);
    expect(screen.getByText("Pre-Order Confirmed")).not.toBeNull();
    expect(screen.getAllByText("Waiting to Order from Supplier").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("In Transit from China")).not.toBeNull();
    expect(screen.getByText("Delivered")).not.toBeNull();
    // Current step marker from actual status, not guesses
    expect(screen.getByText(/current status: waiting to order from supplier/i)).not.toBeNull();
  });

  it("labels the stored purchase-time estimate and never as a guarantee", async () => {
    const { FulfilmentTimeline } = await import("@/components/account/FulfilmentTimeline");
    render(<FulfilmentTimeline item={historyRow} />);
    expect(screen.getByText(/Estimated delivery: 2027-01-01/)).not.toBeNull();
    expect(screen.getByText(/\(estimate, not a guaranteed date\)/)).not.toBeNull();
    // Admin-configured message snapshot preserved at purchase
    expect(screen.getByText("Ordered from our overseas supplier after successful payment.")).not.toBeNull();
  });

  it("shows the delay notice for delayed orders", async () => {
    const { FulfilmentTimeline } = await import("@/components/account/FulfilmentTimeline");
    render(
      <FulfilmentTimeline
        item={{
          ...historyRow,
          fulfilment_status: "delayed",
          fulfilment_history: [
            ...historyRow.fulfilment_history,
            { status: "delayed", at: "2027-01-03T00:00:00Z" },
          ],
        }}
      />,
    );
    expect(screen.getByText(/this order is delayed/i)).not.toBeNull();
    expect(screen.getByText("Delayed")).not.toBeNull();
  });
});

describe("tracking display panel (Part 3.2)", () => {
  it("shows the exact fallback text and no invented tracking when none exists", async () => {
    const { TrackingPanel } = await import("@/components/account/TrackingPanel");
    render(<TrackingPanel item={{ fulfilment_history: [] }} />);
    expect(
      screen.getByText(
        "Tracking information is not available yet. We will update your order when your supplier dispatches the product.",
      ),
    ).not.toBeNull();
    // No tracking controls or invented links appear
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByRole("button", { name: /copy/i })).toBeNull();
  });

  it("separates supplier and Speedaf tracking, with a copy button for the number", async () => {
    const clipboard = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText: clipboard } });
    const { TrackingPanel } = await import("@/components/account/TrackingPanel");
    render(
      <TrackingPanel
        item={{
          supplier_tracking_number: "SF123456789CN",
          supplier_tracking_url: "https://track.example.com/SF123456789CN",
          local_tracking_number: "SDF-998877",
          local_tracking_url: "https://speedaf.example/track/SDF-998877",
          fulfilment_history: [{ status: "with_speedaf", at: "2027-01-05T12:00:00Z" }],
        }}
      />,
    );
    expect(screen.getByText("Supplier (Overseas)")).not.toBeNull();
    expect(screen.getByText("Speedaf (Nigeria)")).not.toBeNull();
    // Supplier URLs stay private; only the intentional Speedaf URL becomes a link.
    const links = screen.getAllByRole("link", { name: /open tracking/i });
    expect(links).toHaveLength(1);
    expect(links[0]!.getAttribute("href")).toBe("https://speedaf.example/track/SDF-998877");
    // Latest verified status + timestamp shown
    expect(screen.getByText(/with speedaf/i)).not.toBeNull();
    expect(screen.getByText(/last update: 2027-01-05/i)).not.toBeNull();

    fireEvent.click(screen.getAllByRole("button", { name: /copy tracking number/i })[0]!);
    await waitFor(() => expect(clipboard).toHaveBeenCalledWith("SF123456789CN"));
  });
});

describe("notification log display (Part 3.3)", () => {
  it("renders the customer's real notification-log entries", async () => {
    const selectMock = vi.fn(() => ({
      eq: () => ({
        order: () =>
          Promise.resolve({
            data: [
              {
                channel: "whatsapp",
                template: "order_confirmed",
                status: "sent",
                recipient_masked: "+23480***5678",
                created_at: "2026-12-12T11:00:00Z",
              },
            ],
            error: null,
          }),
      }),
    }));
    authState.client = {
      from: (table: string) => {
        expect(table).toBe("nextvo_notification_log");
        return { select: selectMock };
      },
    };
    const { NotificationLog } = await import("@/components/account/NotificationLog");
    render(<NotificationLog orderId="order-1" />);
    expect(await screen.findByText(/order_confirmed/)).not.toBeNull();
    expect(screen.getByText(/whatsapp/i)).not.toBeNull();
    expect(screen.getByText(/\+23480\*\*\*5678/)).not.toBeNull();
  });

  it("fails closed to a quiet empty state when the log cannot be read", async () => {
    authState.client = {
      from: () => ({
        select: () => ({
          eq: () => ({ order: () => Promise.resolve({ data: null, error: { message: "no" } }) }),
        }),
      }),
    };
    const { NotificationLog } = await import("@/components/account/NotificationLog");
    const { container } = render(<NotificationLog orderId="order-1" />);
    await waitFor(() => expect(container.textContent ?? "").not.toContain("order_confirmed"));
    expect(container.textContent ?? "").toBe("");
  });
});
