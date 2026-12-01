-- KudaFest brand red (kudafest.kz rgb(220, 79, 64))
alter table public.events
  alter column accent_color set default '#DC4F40';

update public.events
set accent_color = '#DC4F40'
where accent_color in ('#5B21B6', '#0F766E')
   or accent_color is null
   or btrim(accent_color) = '';
