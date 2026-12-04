-- Align order currency storage with multi-currency catalog records.
begin;

alter table public.products drop constraint if exists products_currency_code_check;
alter table public.products
  add constraint products_currency_code_check check (currency_code ~ '^[A-Z]{3}$');

alter table public.orders
  add column if not exists currency_code text not null default 'NGN';
alter table public.orders drop constraint if exists orders_currency_code_check;
alter table public.orders
  add constraint orders_currency_code_check check (currency_code ~ '^[A-Z]{3}$');

alter table public.order_items
  add column if not exists currency_code text not null default 'NGN';
alter table public.order_items drop constraint if exists order_items_currency_code_check;
alter table public.order_items
  add constraint order_items_currency_code_check check (currency_code ~ '^[A-Z]{3}$');

commit;
