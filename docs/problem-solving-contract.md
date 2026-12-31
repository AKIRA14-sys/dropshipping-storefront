# Problem-Solving Finds and product videos: storefront contract

**Status:** storefront code is implemented on branch `arena/86111e79-dropshipping-storefront`. The database columns below are **not present** in the Admin repository's `main` at the time of writing (no migration defines them). They are not live, and nothing here has been applied to Supabase.

## Required Admin migration (dependency, owned by Admin)

Admin must add these columns to `public.products` through its own migration. Storefront code does not ship a SQL migration for them, so there is no competing schema.

| Column                             | Type                             | Meaning                                                                   |
| ---------------------------------- | -------------------------------- | ------------------------------------------------------------------------- |
| `is_problem_solving`               | `boolean not null default false` | Marks the product for Problem-Solving Finds. Independent of its category. |
| `problem_solving_subcategory_slug` | `text null`                      | One of the six slugs below. Unknown values are ignored.                   |
| `product_video_url`                | `text null`                      | Public Supabase storage URL of a `.mp4` or `.webm` file.                  |
| `product_video_poster_url`         | `text null`                      | Public Supabase storage image URL used before playback.                   |
| `product_video_title`              | `text null`                      | Accessible title, max 160 characters.                                     |
| `product_video_approved`           | `boolean not null default false` | Must be `true` before the video is shown publicly.                        |

Allowed subcategory slugs (labels are fixed in `src/lib/problem-solving.ts`):

- `personal-care-solutions` → Personal Care Solutions
- `kitchen-food-solutions` → Kitchen & Food Solutions
- `home-cleaning-solutions` → Home & Cleaning Solutions
- `smart-tech-solutions` → Smart Tech Solutions
- `daily-convenience` → Daily Convenience
- `travel-outdoor-solutions` → Travel & Outdoor Solutions

No subcategory-id table is used. A product's normal `category_id` and `subcategory_id` are unchanged.

## Storefront behaviour

- **Select ladder:** the classification columns are optional. They are dropped and re-probed after 10 minutes if a select reports them missing. A legacy database keeps working, and products read as not Problem-Solving with no video.
- **Collection:** `getProblemSolvingFinds` filters in the database (`is_problem_solving = true`, `active`, category active, limit ≤ 96). The homepage asks for 8. If the columns are missing, the result is an error state, not an empty list.
- **Video:** shown only when `product_video_approved = true` **and** the URL is `https`, on the same Supabase host as product images, under `/storage/v1/object/public/`, and ends in `.mp4` or `.webm`. The MIME type comes from the extension. The video loads with `preload="none"`, has no autoplay, and falls back to photos if it errors.
- **Badges:** top-left "Problem-Solving", top-right "Pre-order" (purchasable only), bottom-left status (sale, new, paused, out of stock).

## Not done here

- No live Supabase check or migration was run.
- No browser or Android device test of badge layout or video playback was performed.
