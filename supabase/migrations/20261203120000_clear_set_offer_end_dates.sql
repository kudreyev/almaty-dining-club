-- Срок сета = даты фестиваля. Старый end_date на set-офферах скрывал их в каталоге.
update public.offers
set end_date = null
where offer_type = 'set'
  and end_date is not null;
