-- Promo film ONLY (Actions → "Promo film"): turns the throwaway local demo database of the job into
-- a dental clinic branded "Saudi Dental Consultants" (proposal for a pitch). FAKE patients only.
-- Never run against the demo or live database.
begin;
do $$
declare
  t uuid;
  dental uuid;
  nawaf uuid;
  ortho uuid;
  video uuid;
begin
  select id into t from public.tenants where slug = 'derma' and is_demo;
  if t is null then raise exception 'no demo clinic'; end if;
  perform set_config('app.tenant_id', t::text, true);

  update public.tenants
     set name_ar = 'الإستشاريين السعوديين لطب الأسنان',
         name_en = 'Saudi Dental Consultants',
         brand_color = '#1F4A93'
   where id = t;

  select id into dental from public.departments where tenant_id = t and code = 'dental';
  update public.departments set is_active = true where id = dental;
  select m.id into nawaf from public.tenant_members m join public.users u on u.id = m.user_id
   where m.tenant_id = t and u.email = 'dr.nawaf@derma.demo';

  -- A dental clinic: only dental services online.
  update public.services set online_bookable = false where tenant_id = t and department_id <> dental;

  -- Orthodontics (braces), with its 12-session package, by the orthodontist.
  insert into public.services (tenant_id, department_id, code, name_ar, name_en, duration_minutes,
      buffer_minutes, price_halalas, online_bookable, is_demo_value, sort_order)
    values (t, dental, 'orthodontics', 'تقويم الأسنان', 'Orthodontics (Braces)', 30, 0, 45000, true, true, 0)
    returning id into ortho;
  insert into public.service_practitioners (tenant_id, service_id, member_id) values (t, ortho, nawaf);
  insert into public.package_templates (tenant_id, service_id, name_ar, name_en, sessions_count,
      price_halalas, validity_days)
    values (t, ortho, 'باقة تقويم الأسنان — 12 جلسة متابعة', 'Braces — 12 follow-up visits', 12,
      1200000, 540);

  -- Video consultation: the orthodontist's.
  select id into video from public.services where tenant_id = t and is_virtual limit 1;
  if video is not null then
    update public.services
       set department_id = dental, online_bookable = true,
           name_ar = 'استشارة مرئية لتقويم الأسنان', name_en = 'Braces video consultation'
     where id = video;
    delete from public.service_practitioners where tenant_id = t and service_id = video;
    insert into public.service_practitioners (tenant_id, service_id, member_id) values (t, video, nawaf);
  end if;

  -- The coming days show a dental day: other departments' bookings are cancelled.
  update public.appointments a
     set status = 'cancelled', cancel_reason = 'promo'
    from public.services s
   where s.id = a.service_id and a.tenant_id = t and s.department_id <> dental
     and a.status in ('booked', 'confirmed', 'pending')
     and a.starts_at >= now() - interval '1 day';

  -- No leftover demo waiting-list offers; no other clinic's map links in the messages.
  delete from public.waitlist_entries where tenant_id = t;
  update public.branches set map_url = null where tenant_id = t;

  -- The website (proposed design): SDC's own words, no pictures of anyone.
  update public.tenant_settings set site = jsonb_build_object(
      'eyebrowAr', 'الإستشاريين السعوديين لطب الأسنان',
      'eyebrowEn', 'Saudi Dental Consultants',
      'headlineAr', 'رعاية أسنانك على أيدي استشاريين',
      'headlineEn', 'Dental care by consultants',
      'aboutAr', 'نقدّم في الإستشاريين السعوديين لطب الأسنان رعاية متكاملة للأسنان: الفحص والتنظيف، والتقويم، والزراعة، والتجميل، بخطة علاج واضحة لكل مريض.',
      'aboutEn', 'Saudi Dental Consultants offers complete dental care: check-ups and cleaning, braces, implants and cosmetic dentistry, with a clear treatment plan for every patient.',
      'departments', jsonb_build_array(jsonb_build_object(
          'key', 'dental', 'nameAr', 'طب الأسنان', 'nameEn', 'Dentistry',
          'textAr', 'الفحص والتنظيف، تقويم الأسنان، الزراعة، الحشوات وعلاج العصب، وتجميل الابتسامة.',
          'textEn', 'Check-ups and cleaning, braces, implants, fillings and root canals, smile design.',
          'specialties', jsonb_build_array())),
      'silos', jsonb_build_array(jsonb_build_object(
          'key', 'dental', 'dept', 'dental', 'nameAr', 'خدماتنا', 'nameEn', 'Our services',
          'items', jsonb_build_array(
            jsonb_build_object('ar', 'تقويم الأسنان', 'en', 'Braces'),
            jsonb_build_object('ar', 'تنظيف الأسنان', 'en', 'Cleaning'),
            jsonb_build_object('ar', 'زراعة الأسنان', 'en', 'Implants'),
            jsonb_build_object('ar', 'الحشوات وعلاج العصب', 'en', 'Fillings and root canals'),
            jsonb_build_object('ar', 'تبييض الأسنان', 'en', 'Whitening'))))
    )
   where tenant_id = t;
end $$;
commit;
