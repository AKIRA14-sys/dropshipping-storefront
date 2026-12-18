import { buildFulfilmentTimeline, readFulfilmentHistory, preOrderStatusMeta } from "@/lib/preorder-contract";

export interface FulfilmentTimelineItem {
  fulfilment_type?: string | null;
  fulfilment_status?: string | null;
  fulfilment_history?: unknown;
  estimated_delivery_start?: string | null;
  estimated_delivery_end?: string | null;
  pre_order_message_snapshot?: string | null;
}

/**
 * Visual fulfilment timeline (Part 3.1) built ONLY from the real
 * fulfilment_status + fulfilment_history stored at purchase/transition time.
 * Estimates are labelled as estimates; delays surface an explicit notice.
 */
export function FulfilmentTimeline({ item }: { item: FulfilmentTimelineItem }) {
  const history = readFulfilmentHistory(item.fulfilment_history);
  const currentStatus = item.fulfilment_status ?? "";
  const steps = buildFulfilmentTimeline(history, currentStatus);
  const currentMeta = preOrderStatusMeta(currentStatus);
  const isDelayed = currentStatus === "delayed";

  return (
    <section className="fulfilment-timeline" aria-label="Fulfilment progress">
      {item.estimated_delivery_start && item.estimated_delivery_end && (
        <p className="fulfilment-estimate">
          {`Estimated delivery: ${item.estimated_delivery_start} – ${item.estimated_delivery_end} (estimate, not a guaranteed date)`}
        </p>
      )}
      {item.pre_order_message_snapshot && (
        <p className="fulfilment-message">{item.pre_order_message_snapshot}</p>
      )}
      {isDelayed && (
        <p className="fulfilment-delay-notice" role="status">
          This order is delayed. Our team is following up with the supplier and will update you here.
        </p>
      )}
      <p className="fulfilment-current">Current status: {currentMeta.label}</p>
      <ol className="fulfilment-steps">
        {steps.map((step) => (
          <li key={step.key} className={`fulfilment-step is-${step.state}`}>
            <span className="fulfilment-step-label">{step.label}</span>
            {step.at && <span className="fulfilment-step-at">{step.at}</span>}
          </li>
        ))}
      </ol>
    </section>
  );
}
