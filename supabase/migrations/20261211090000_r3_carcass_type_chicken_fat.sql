-- Adds "มันไก่แช่แข็ง" (frozen chicken fat) to the fixed ร.3 carcass type
-- list, so catalog products and ร.3 permit rows can use it. Additive only:
-- existing types, products and permits are untouched, and re-running is a no-op.
-- sort_order 75 lists chicken as meat, fat, skin (same order as pork).

insert into public.tgd_r3_carcass_types (code, animal_type, label_th, sort_order) values
  ('CHICKEN_FAT_FROZEN', 'ไก่', 'มันไก่แช่แข็ง', 75)
on conflict (code) do nothing;
