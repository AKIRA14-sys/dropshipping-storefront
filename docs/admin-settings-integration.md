# NEXTVO Admin (`nextvo-admin`) ↔ Storefront (`nextvo-shop`) Shared Supabase Guide

Both **`nextvo-admin`** and **`nextvo-shop`** connect to the same Supabase database. Run `supabase/migrations/010_nextvo_pod_qr_settings_and_trust.sql` in the Supabase SQL Editor once, and every setting below can be edited live from **`nextvo-admin`** with zero code redeployment.

---

## 1. Store Settings (`public.store_settings` — row `id = 'default'`)

Update row `id = 'default'` in `public.store_settings` from `nextvo-admin`:

| Column                              | Type                            | Default                                      | Purpose on Storefront                                                          |
| :---------------------------------- | :------------------------------ | :------------------------------------------- | :----------------------------------------------------------------------------- |
| `owner_name`                        | `text`                          | `'Akira'`                                    | Shown in Trust Section, About, Returns & Contact                               |
| `store_location`                    | `text`                          | `'Ring Road / Challenge, Ibadan, Oyo State'` | Dispatch landmark shown across storefront                                      |
| `whatsapp_number`                   | `text`                          | `'08079239097'`                              | Floating green WhatsApp button, Product WhatsApp Order, Receipt & Return links |
| `working_hours`                     | `text`                          | `'Mon–Sat, 8:00 AM – 7:00 PM...'`            | Displayed in Trust & Contact cards                                             |
| `pod_enabled`                       | `boolean`                       | `true`                                       | Enables/disables Pay on Delivery storewide                                     |
| `pod_coverage`                      | `'ibadan_only' \| 'nationwide'` | `'ibadan_only'`                              | Restricts POD to Ibadan / Oyo State or opens nationwide                        |
| `commitment_fee_ibadan_ngn`         | `numeric(12,2)`                 | `1500`                                       | Upfront commitment fee inside Ibadan (subtracted from total)                   |
| `commitment_fee_outside_ngn`        | `numeric(12,2)`                 | `2000`                                       | Upfront commitment fee outside Ibadan (subtracted from total)                  |
| `ibadan_delivery_fee_ngn`           | `numeric(12,2)`                 | `1500`                                       | Standard customer-paid Ibadan delivery fee (after First-20 promo ends)         |
| `ibadan_cutoff_hour`                | `integer`                       | `12`                                         | Same-day dispatch cutoff hour (12 = 12:00 PM)                                  |
| `ibadan_same_day_note`              | `text`                          | `'Order before 12:00 PM...'`                 | Ibadan delivery promise on PDP & Checkout                                      |
| `outside_ibadan_delivery_note`      | `text`                          | `'2–3 business days...'`                     | Nationwide delivery promise on PDP & Checkout                                  |
| `return_window_days_min` / `max`    | `integer`                       | `3` / `5`                                    | Return window days shown on PDP & `/returns`                                   |
| `first_orders_promo_enabled`        | `boolean`                       | `true`                                       | Master switch for First-N Orders Offer                                         |
| `first_orders_promo_limit`          | `integer`                       | `20`                                         | Auto-stops promo once confirmed orders reach this count                        |
| `first_orders_free_ibadan_delivery` | `boolean`                       | `true`                                       | Gives ₦0 delivery inside Ibadan (never outside Ibadan) during promo            |
| `first_orders_gift_label`           | `text`                          | `'Free Type-C Cable Gift'`                   | Bonus gift attached to qualifying orders                                       |
| `pre_dispatch_video_enabled`        | `boolean`                       | `true`                                       | Shows "Send me Tested-Before-Dispatch WhatsApp video" checkbox                 |
| `inspect_before_balance_enabled`    | `boolean`                       | `true`                                       | Shows "Inspect package before paying balance" badge                            |

---

## 2. Customer Reviews (`public.store_reviews`)

Starts with 5 honest placeholder slots (`slot_number = 1..5`, `is_placeholder = true`). When a real buyer sends a review:

- Set `is_placeholder = false`
- Set `customer_name`, `customer_location`, optional `customer_photo_url`, `rating` (`1..5`), `review_text`, and `verified_purchase = true`.

---

## 3. Orders, Rider QR Code & Live Tracking (`public.orders`)

Every order now stores:

- `payment_plan`: `'pay_now'` or `'pay_on_delivery'`
- `commitment_fee_ngn`, `amount_paid_ngn`, `balance_due_ngn`
- `balance_payment_token`: Unique token for the Rider QR Code URL:
  - **Customer Balance Page:** `https://nextvo-shop.vercel.app/pay-balance/<balance_payment_token>`
  - **Printable Rider QR Slip:** `https://nextvo-shop.vercel.app/pay-balance/<balance_payment_token>?rider=1`
- `delivery_pin`: 4-digit PIN shown on the customer's receipt to verify delivery
- `request_test_video`: `true` when the buyer asked for a pre-dispatch WhatsApp test video
- `rider_name` & `rider_phone`: Fill these in `nextvo-admin` when dispatching (`status = 'shipped'`) and they appear live on `/track`!

---

## 4. Product Page "What is in the Box" & "How to Use It" (`public.products.attributes`)

Inside `products.attributes` JSONB in `nextvo-admin`, you can set:

```json
{
  "whats_in_the_box": ["1x 20,000mAh Fast Power Bank", "1x Type-C Charging Cable", "1x User Guide"],
  "how_to_use": ["Charge fully to 100% before first use", "Plug phone into the fast-charge USB/Type-C port"]
}
```
