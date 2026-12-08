-- =====================================================================
-- Fase 1 — Inmutabilidad de facturas, numeración en BD, rectificativas,
-- snapshots fiscales, ajustes de pie de factura y seguridad.
-- Aplicada en Supabase "Facturacion" (ngpxebpizpliabcihmlp) el 2026-12-08.
-- =====================================================================

-- ---------- Seguridad ----------
revoke execute on function public.handle_new_user() from public, anon, authenticated;
alter function public.handle_new_user() set search_path = public;

-- ---------- Ajustes ----------
alter table public.settings
  add column if not exists template_color text,
  add column if not exists phone text,
  add column if not exists iban text,
  add column if not exists bank_name text,
  add column if not exists irpf_rate numeric(5,2) not null default 0;

-- ---------- Facturas emitidas ----------
alter table public.invoices
  add column if not exists series text not null default 'F',
  add column if not exists tax_rate numeric(5,2),
  add column if not exists irpf_rate numeric(5,2) not null default 0,
  add column if not exists irpf_amount numeric(10,2) not null default 0,
  add column if not exists rectifies_invoice_id uuid references public.invoices(id) on delete restrict,
  add column if not exists rectification_reason text,
  add column if not exists client_snapshot jsonb,
  add column if not exists issuer_snapshot jsonb,
  add column if not exists issued_at timestamptz;

alter table public.invoices alter column invoice_number drop not null;

alter table public.invoices drop constraint if exists invoices_series_chk;
alter table public.invoices add constraint invoices_series_chk check (series in ('F','R'));
alter table public.invoices drop constraint if exists invoices_status_chk;
alter table public.invoices add constraint invoices_status_chk check (status in ('Borrador','Enviada','Pagada','Vencida'));

-- Backfill del histórico (antes de crear el trigger de bloqueo)
update public.invoices
   set tax_rate = case when subtotal = 0 then 0 else round(tax / subtotal * 100) end
 where tax_rate is null;

update public.invoices set issued_at = created_at
 where status <> 'Borrador' and issued_at is null;

update public.invoices i
   set client_snapshot = jsonb_build_object(
         'name', c.name, 'tax_id', c.tax_id, 'address', c.address, 'email', c.email,
         'is_eu_vat_exempt', coalesce(c.is_eu_vat_exempt, false))
  from public.clients c
 where c.id = i.client_id and i.status <> 'Borrador' and i.client_snapshot is null;

update public.invoices i
   set issuer_snapshot = jsonb_build_object(
         'name', s.name, 'commercial_name', s.commercial_name, 'tax_id', s.tax_id,
         'address', s.address, 'email', s.email)
  from public.settings s
 where s.user_id = i.user_id and i.status <> 'Borrador' and i.issuer_snapshot is null;

create unique index if not exists invoices_user_number_uidx
  on public.invoices (user_id, invoice_number) where invoice_number is not null;

-- ---------- Contadores (numeración correlativa sin huecos) ----------
create table if not exists public.invoice_counters (
  user_id uuid not null references auth.users(id) on delete cascade,
  series text not null,
  last_number integer not null default 0,
  primary key (user_id, series)
);
alter table public.invoice_counters enable row level security;
drop policy if exists "Lectura de contadores propios" on public.invoice_counters;
create policy "Lectura de contadores propios" on public.invoice_counters
  for select using (auth.uid() = user_id);
-- Sin políticas de escritura: solo el trigger (SECURITY DEFINER) los modifica.

insert into public.invoice_counters (user_id, series, last_number)
select user_id, 'F',
       max(nullif(regexp_replace(split_part(invoice_number, '-', 2), '\D', '', 'g'), '')::int)
  from public.invoices
 where invoice_number is not null and series = 'F'
 group by user_id
on conflict (user_id, series) do nothing;

-- ---------- Trigger de integridad ----------
create or replace function public.invoices_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_next int;
  v_last_date date;
  v_client public.clients%rowtype;
  v_settings public.settings%rowtype;
begin
  -- Borrado: solo borradores
  if tg_op = 'DELETE' then
    if old.status <> 'Borrador' then
      raise exception 'La factura % ya está emitida y no se puede borrar. Emite una factura rectificativa.', old.invoice_number;
    end if;
    return old;
  end if;

  -- Factura ya emitida: solo cambia el estado de cobro y el vencimiento
  if tg_op = 'UPDATE' and old.status <> 'Borrador' then
    if new.status = 'Borrador' then
      raise exception 'La factura % ya está emitida y no puede volver a borrador.', old.invoice_number;
    end if;
    if (new.user_id, new.invoice_number, new.series, new.client_id, new.issue_date, new.items,
        new.subtotal, new.tax, new.total, new.tax_rate, new.irpf_rate, new.irpf_amount,
        new.rectifies_invoice_id, new.rectification_reason, new.client_snapshot,
        new.issuer_snapshot, new.issued_at)
       is distinct from
       (old.user_id, old.invoice_number, old.series, old.client_id, old.issue_date, old.items,
        old.subtotal, old.tax, old.total, old.tax_rate, old.irpf_rate, old.irpf_amount,
        old.rectifies_invoice_id, old.rectification_reason, old.client_snapshot,
        old.issuer_snapshot, old.issued_at) then
      raise exception 'La factura % ya está emitida: solo puede cambiar su estado de cobro. Para corregirla, emite una rectificativa.', old.invoice_number;
    end if;
    return new;
  end if;

  -- Borrador: sin número ni snapshots
  if new.status = 'Borrador' then
    new.invoice_number := null;
    new.issued_at := null;
    new.client_snapshot := null;
    new.issuer_snapshot := null;
    return new;
  end if;

  -- ===== Emisión (INSERT directo como emitida o paso Borrador -> emitida) =====
  if new.series = 'R' then
    if new.rectifies_invoice_id is null or coalesce(btrim(new.rectification_reason), '') = '' then
      raise exception 'Una factura rectificativa debe indicar la factura rectificada y el motivo.';
    end if;
    if not exists (select 1 from public.invoices
                    where id = new.rectifies_invoice_id and user_id = new.user_id and status <> 'Borrador') then
      raise exception 'La factura rectificada no existe o no está emitida.';
    end if;
  elsif new.rectifies_invoice_id is not null then
    raise exception 'Solo las facturas de la serie R pueden rectificar otra factura.';
  end if;

  select max(issue_date) into v_last_date
    from public.invoices
   where user_id = new.user_id and series = new.series and status <> 'Borrador' and id <> new.id;
  if v_last_date is not null and new.issue_date < v_last_date then
    raise exception 'La fecha de emisión (%) no puede ser anterior a la de la última factura emitida de la serie % (%).',
      to_char(new.issue_date, 'DD/MM/YYYY'), new.series, to_char(v_last_date, 'DD/MM/YYYY');
  end if;

  insert into public.invoice_counters as c (user_id, series, last_number)
  values (new.user_id, new.series, 1)
  on conflict (user_id, series) do update set last_number = c.last_number + 1
  returning last_number into v_next;

  new.invoice_number := case when new.series = 'R' then 'R' else '' end
                        || extract(year from new.issue_date)::int || '-' || lpad(v_next::text, 4, '0');

  select * into v_client from public.clients where id = new.client_id;
  new.client_snapshot := jsonb_build_object(
    'name', v_client.name, 'tax_id', v_client.tax_id, 'address', v_client.address,
    'email', v_client.email, 'is_eu_vat_exempt', coalesce(v_client.is_eu_vat_exempt, false));

  select * into v_settings from public.settings where user_id = new.user_id;
  new.issuer_snapshot := jsonb_build_object(
    'name', v_settings.name, 'commercial_name', v_settings.commercial_name,
    'tax_id', v_settings.tax_id, 'address', v_settings.address, 'email', v_settings.email,
    'phone', v_settings.phone, 'iban', v_settings.iban, 'bank_name', v_settings.bank_name);

  new.issued_at := now();
  return new;
end;
$$;

revoke execute on function public.invoices_guard() from public, anon, authenticated;

drop trigger if exists invoices_guard_trg on public.invoices;
create trigger invoices_guard_trg
  before insert or update or delete on public.invoices
  for each row execute function public.invoices_guard();
