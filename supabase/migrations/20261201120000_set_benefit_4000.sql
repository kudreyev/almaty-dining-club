-- Выгода сета: меню ≈ цена гостя + 4 000 (сет ~8 000, гость платит ~4 000).
update public.offers
set
  menu_value_kzt = coalesce(price_kzt, 4000) + 4000,
  estimated_value = 4000
where offer_type = 'set';
