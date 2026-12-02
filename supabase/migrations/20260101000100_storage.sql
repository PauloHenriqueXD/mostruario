-- =====================================================================
-- Mostruário — storage das fotos das peças
-- Bucket público para leitura (a vitrine online usa as fotos); só usuários
-- autorizados enviam, trocam ou removem.
-- =====================================================================
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('fotos-pecas', 'fotos-pecas', true, 5242880, array['image/jpeg','image/webp','image/png'])
on conflict (id) do nothing;

create policy "fotos: autorizados leem" on storage.objects
  for select to authenticated using (bucket_id = 'fotos-pecas' and (select public.usuario_autorizado()));
create policy "fotos: autorizados enviam" on storage.objects
  for insert to authenticated with check (bucket_id = 'fotos-pecas' and (select public.usuario_autorizado()));
create policy "fotos: autorizados alteram" on storage.objects
  for update to authenticated using (bucket_id = 'fotos-pecas' and (select public.usuario_autorizado()));
create policy "fotos: autorizados removem" on storage.objects
  for delete to authenticated using (bucket_id = 'fotos-pecas' and (select public.usuario_autorizado()));
