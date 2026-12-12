-- Read-only diagnostic for the consolidated workbook importer.
-- Run this in Supabase SQL Editor before changing company_nests.
-- It shows every Rwanda/Nigeria nest row beside the five workbook tabs that
-- failed to map, including inactive rows and normalized identifiers.

with target_tabs(tab_name, country_code) as (
  values
    ('RW-1', 'RW'),
    ('RW-2', 'RW'),
    ('KD-1', 'NG'),
    ('BY-1', 'NG'),
    ('CR-1', 'NG')
),
nest_rows as (
  select
    n.nest_id,
    n.country,
    case
      when upper(trim(n.country)) in ('RW', 'RWANDA') then 'RW'
      when upper(trim(n.country)) in ('NG', 'NIGERIA') then 'NG'
      when upper(trim(n.country)) in ('GH', 'GHANA') then 'GH'
      when upper(trim(n.country)) in ('CI', 'COTE D''IVOIRE', 'CÔTE D''IVOIRE', 'IVORY COAST') then 'CI'
      when upper(trim(n.country)) in ('KE', 'KENYA') then 'KE'
      else upper(trim(n.country))
    end as country_code,
    n.nest_key,
    n.nest_name,
    n.is_production_nest,
    regexp_replace(lower(coalesce(n.nest_key, '')), '[^a-z0-9]', '', 'g') as compact_nest_key,
    regexp_replace(lower(coalesce(n.nest_name, '')), '[^a-z0-9]', '', 'g') as compact_nest_name
  from public.company_nests n
),
affected_nests as (
  select *
  from nest_rows
  where country_code in ('RW', 'NG')
)
select
  t.tab_name as workbook_tab,
  t.country_code as expected_country,
  n.nest_id,
  n.country as database_country,
  n.nest_key,
  n.nest_name,
  n.is_production_nest,
  n.compact_nest_key,
  n.compact_nest_name,
  (
    n.compact_nest_key = regexp_replace(lower(t.tab_name), '[^a-z0-9]', '', 'g')
    or right(n.compact_nest_key, length(regexp_replace(lower(t.tab_name), '[^a-z0-9]', '', 'g'))) = regexp_replace(lower(t.tab_name), '[^a-z0-9]', '', 'g')
    or position(regexp_replace(lower(t.tab_name), '[^a-z0-9]', '', 'g') in n.compact_nest_name) > 0
  ) as likely_tab_code_match
from target_tabs t
left join affected_nests n on n.country_code = t.country_code
order by t.country_code, t.tab_name, n.nest_id;

-- Summary: shows whether each failed tab has any likely match, and whether at
-- least one such match is active for production. Review the detailed result
-- above before changing the production flag or nest key.
with target_tabs(tab_name, country_code) as (
  values
    ('RW-1', 'RW'),
    ('RW-2', 'RW'),
    ('KD-1', 'NG'),
    ('BY-1', 'NG'),
    ('CR-1', 'NG')
),
nest_rows as (
  select
    n.nest_id,
    case
      when upper(trim(n.country)) in ('RW', 'RWANDA') then 'RW'
      when upper(trim(n.country)) in ('NG', 'NIGERIA') then 'NG'
      else upper(trim(n.country))
    end as country_code,
    n.nest_key,
    n.nest_name,
    n.is_production_nest,
    regexp_replace(lower(coalesce(n.nest_key, '')), '[^a-z0-9]', '', 'g') as compact_nest_key,
    regexp_replace(lower(coalesce(n.nest_name, '')), '[^a-z0-9]', '', 'g') as compact_nest_name
  from public.company_nests n
),
matches as (
  select
    t.tab_name,
    t.country_code,
    n.nest_id,
    n.nest_key,
    n.nest_name,
    n.is_production_nest
  from target_tabs t
  join nest_rows n on n.country_code = t.country_code
  where
    n.compact_nest_key = regexp_replace(lower(t.tab_name), '[^a-z0-9]', '', 'g')
    or right(n.compact_nest_key, length(regexp_replace(lower(t.tab_name), '[^a-z0-9]', '', 'g'))) = regexp_replace(lower(t.tab_name), '[^a-z0-9]', '', 'g')
    or position(regexp_replace(lower(t.tab_name), '[^a-z0-9]', '', 'g') in n.compact_nest_name) > 0
)
select
  t.tab_name as workbook_tab,
  t.country_code as expected_country,
  count(m.nest_id) as likely_match_count,
  count(m.nest_id) filter (where m.is_production_nest) as active_production_match_count,
  coalesce(string_agg(
    format('%s · %s [%s]', coalesce(m.nest_key, '(no key)'), m.nest_name, case when m.is_production_nest then 'active' else 'inactive' end),
    '; ' order by m.nest_id
  ) filter (where m.nest_id is not null), 'No likely nest row found') as likely_matches
from target_tabs t
left join matches m on m.tab_name = t.tab_name and m.country_code = t.country_code
group by t.tab_name, t.country_code
order by t.country_code, t.tab_name;
