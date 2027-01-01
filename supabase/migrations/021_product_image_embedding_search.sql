-- Migration 021: lock image embeddings to SigLIP 2 (768 dimensions), add the cosine index,
-- and add the nearest-image search function used by the camera search.
-- REVIEW AND APPLY MANUALLY; no SQL is executed by tests or by the application.
--
-- Prerequisite: migration 020 (public.product_image_embeddings, pgvector enabled).
-- Run on an empty table, or after deleting rows whose dimension is not 768. The ALTER below
-- fails on any other rows, so nothing is changed silently.
--
-- Model: google/siglip2-base-patch16-224, 768 dimensions, cosine distance (vector_cosine_ops).
-- Search results are candidates. The caller keeps only published, active products.
-- The function is callable by the service role only.

alter table public.product_image_embeddings
  alter column embedding type vector(768);

alter table public.product_image_embeddings
  add constraint product_image_embeddings_dims_check
  check (embedding_dims = 768 and vector_dims(embedding) = 768);

create index if not exists product_image_embeddings_cosine_hnsw
  on public.product_image_embeddings
  using hnsw (embedding vector_cosine_ops);

create or replace function public.match_product_image_embeddings(
  query_embedding vector(768),
  match_count integer,
  model_id text
)
returns table (
  product_id uuid,
  image_url text,
  similarity double precision
)
language sql
stable
security invoker
set search_path = public
as $$
  select e.product_id,
         e.image_url,
         1 - (e.embedding <=> query_embedding) as similarity
  from public.product_image_embeddings e
  where e.embedding_model = model_id
    and e.distance_op = 'cosine'
  order by e.embedding <=> query_embedding
  limit least(greatest(match_count, 1), 50);
$$;

revoke all on function public.match_product_image_embeddings(vector, integer, text)
  from public, anon, authenticated;
grant execute on function public.match_product_image_embeddings(vector, integer, text)
  to service_role;
