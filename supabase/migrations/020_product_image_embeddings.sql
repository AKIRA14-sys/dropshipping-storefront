-- Migration 020: product image embedding store for camera search (pgvector).
-- REVIEW AND APPLY MANUALLY; no SQL is executed by tests or by the application.
--
-- Prerequisite: public.products (uuid primary key) from migration 002 or later.
--
-- This migration creates the table only. The vector dimension is not fixed yet, because the
-- embedding model has not been chosen. A later migration will add the dimension check and the
-- ANN index once the model ID and its output size are recorded in embedding_model and
-- embedding_dims. Until then, rows are written with embedding_dims set to the model's real size.
--
-- Access: row level security is enabled with no policies, so anon and authenticated clients
-- cannot read or write. Only the server, using the service role, touches this table.
--
-- Supabase must have the pgvector extension available on the project. Confirm before applying:
--   select * from pg_available_extensions where name = 'vector';

create extension if not exists vector;

create table if not exists public.product_image_embeddings (
  id bigint generated always as identity primary key,
  product_id uuid not null references public.products(id) on delete cascade,
  image_url text not null,
  embedding_model text not null,
  embedding_dims integer not null check (embedding_dims > 0),
  distance_op text not null default 'cosine'
    check (distance_op in ('cosine', 'l2', 'inner_product')),
  embedding vector not null,
  indexed_at timestamptz not null default now(),
  unique (product_id, image_url, embedding_model)
);

create index if not exists product_image_embeddings_product_idx
  on public.product_image_embeddings (product_id);

alter table public.product_image_embeddings enable row level security;

comment on table public.product_image_embeddings is
  'Image embeddings for camera search. Server-only (service role). Dimension check and ANN index are added in a later migration once the embedding model is fixed.';
