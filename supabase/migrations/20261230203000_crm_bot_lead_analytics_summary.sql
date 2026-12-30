-- Migration: Add 0-PII Bot & Omnichannel Lead Performance reporting fields to crm_get_analytics_summary_v1
-- Additive keys only: bot_performance, bot_by_channel_account, bot_by_fb_campaign.
-- Preserves existing RBAC, branch-leader hard scoping, and S0-T1-C ACLs verbatim.

begin;

create or replace function public.crm_get_analytics_summary_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_date_from date default null,
  p_date_to date default null,
  p_source_channel text default null,
  p_campaign_id uuid default null,
  p_project_id text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today_vn date := public.direct_entry_authorization_date();
  v_date_to date := coalesce(p_date_to, v_today_vn);
  v_date_from date := coalesce(p_date_from, v_date_to - 29);
  v_channel text := nullif(pg_catalog.upper(pg_catalog.btrim(p_source_channel)), '');
  v_project_id text := nullif(pg_catalog.btrim(p_project_id), '');
  v_funnel jsonb;
  v_by_channel jsonb := '[]'::jsonb;
  v_by_campaign jsonb := '[]'::jsonb;
  v_by_staff jsonb := '[]'::jsonb;
  v_by_project jsonb := '[]'::jsonb;
  v_by_tag jsonb := '[]'::jsonb;
  v_by_channel_account jsonb := '[]'::jsonb;
  v_by_branch jsonb := '[]'::jsonb;
  v_omnichannel jsonb;
  v_bot_performance jsonb;
  v_bot_by_channel_account jsonb := '[]'::jsonb;
  v_bot_by_fb_campaign jsonb := '[]'::jsonb;
  v_access jsonb;
  v_is_branch_scoped boolean := false;
  v_managed_branch_ids uuid[] := array[]::uuid[];
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'BOD_ANALYTICS');
  v_is_branch_scoped := coalesce((v_access->>'is_branch_scoped_manager')::boolean, false);
  v_managed_branch_ids := coalesce(
    array(
      select (pg_catalog.jsonb_array_elements_text(coalesce(v_access->'managed_branch_ids', '[]'::jsonb)))::uuid
    ),
    array[]::uuid[]
  );

  if v_date_from > v_date_to then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_channel is not null and v_channel not in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OFFBOARDING', 'OTHER') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  with scoped_cycles as materialized (
    select
      c.care_cycle_id,
      c.queue_state,
      c.stage,
      c.assigned_app_user_id,
      c.first_attempt_at,
      c.last_meaningful_touch_at,
      c.next_action_due_at,
      c.latest_source_channel,
      c.source_channel_account_id,
      c.source_branch_id,
      c.source_external_account_id,
      c.source_external_account_name,
      c.target_project_id,
      coalesce(
        (
          select ls0.source_channel
            from public.crm_lead_sources ls0
           where ls0.care_cycle_id = c.care_cycle_id
           order by ls0.captured_at asc, ls0.lead_source_id asc
           limit 1
        ),
        c.latest_source_channel
      ) as origin_channel
    from public.crm_care_cycles c
    where (c.created_at at time zone 'Asia/Ho_Chi_Minh')::date between v_date_from and v_date_to
      and (not v_is_branch_scoped or c.source_branch_id = any(v_managed_branch_ids))
      and (v_channel is null or c.latest_source_channel = v_channel)
      and (v_project_id is null or c.target_project_id = v_project_id)
      and (
        p_campaign_id is null
        or exists (
          select 1 from public.crm_lead_sources ls
           where ls.care_cycle_id = c.care_cycle_id
             and ls.campaign_id = p_campaign_id
        )
      )
  ),
  confirmed_cycles as materialized (
    select distinct cv.care_cycle_id, cv.marketing_owner_app_user_id
      from public.crm_conversions cv
     where cv.status = 'CONFIRMED'
       and cv.care_cycle_id in (select sc.care_cycle_id from scoped_cycles sc)
  ),
  scoped_sources as materialized (
    select ls.lead_source_id, ls.care_cycle_id, ls.source_channel, ls.campaign_id,
           ls.channel_account_id, ls.source_branch_id, ls.external_account_id, ls.external_account_name
      from public.crm_lead_sources ls
     where ls.care_cycle_id in (select sc.care_cycle_id from scoped_cycles sc)
       and (v_channel is null or ls.source_channel = v_channel)
       and (p_campaign_id is null or ls.campaign_id = p_campaign_id)
  ),
  cycle_attempt_counts as materialized (
    select
      atp.care_cycle_id,
      pg_catalog.count(*)::integer as attempt_count
    from public.crm_contact_attempts atp
    where atp.care_cycle_id in (select sc.care_cycle_id from scoped_cycles sc)
    group by atp.care_cycle_id
  ),
  cycle_appt_counts as materialized (
    select
      a.care_cycle_id,
      pg_catalog.count(*)::integer as scheduled_count
    from public.crm_appointments a
    where a.care_cycle_id in (select sc.care_cycle_id from scoped_cycles sc)
      and a.status = 'SCHEDULED'
    group by a.care_cycle_id
  ),
  scoped_conversations as materialized (
    select
      cv.conversation_id,
      ca.channel_kind,
      cv.has_phone,
      cv.waiting_agent_reply_since,
      cv.first_agent_reply_at,
      cv.created_at,
      c.queue_state
    from public.crm_conversations cv
    join public.crm_channel_accounts ca
      on ca.channel_account_id = cv.channel_account_id
    left join lateral (
      select c0.*
        from public.crm_care_cycles c0
       where c0.contact_id = cv.contact_id
         and (
           c0.queue_state in ('ASSIGNED', 'QUEUED')
           or c0.care_cycle_id = cv.care_cycle_id
         )
       order by (c0.queue_state in ('ASSIGNED', 'QUEUED')) desc,
                (c0.care_cycle_id = cv.care_cycle_id) desc,
                c0.created_at desc
       limit 1
    ) c on true
    where (cv.created_at at time zone 'Asia/Ho_Chi_Minh')::date between v_date_from and v_date_to
      and (not v_is_branch_scoped or coalesce(c.source_branch_id, ca.branch_id) = any(v_managed_branch_ids))
      and (
        v_channel is null
        or (case when ca.channel_kind = 'ZALO_OA' then 'ZALO_OA' else 'FACEBOOK' end) = v_channel
      )
      and (v_project_id is null or c.target_project_id = v_project_id)
      and (
        p_campaign_id is null
        or exists (
          select 1 from public.crm_lead_sources ls
           where ls.care_cycle_id = coalesce(c.care_cycle_id, cv.care_cycle_id)
             and ls.campaign_id = p_campaign_id
        )
      )
  )
  select
    (
      select pg_catalog.jsonb_build_object(
        'total_cycles', pg_catalog.count(*)::integer,
        'queued_count', pg_catalog.count(*) filter (where sc.queue_state = 'QUEUED')::integer,
        'assigned_count', pg_catalog.count(*) filter (where sc.queue_state = 'ASSIGNED')::integer,
        'contacting_count', pg_catalog.count(*) filter (where sc.stage = 'CONTACTING')::integer,
        'interview_scheduled_count', pg_catalog.count(*) filter (where sc.stage = 'INTERVIEW_SCHEDULED')::integer,
        'pending_intake_count', pg_catalog.count(*) filter (where sc.stage = 'PENDING_INTAKE')::integer,
        'waiting_intake_count', 0,
        'converted_count', pg_catalog.count(*) filter (where sc.stage = 'CONVERTED' or cc.care_cycle_id is not null)::integer,
        'closed_no_convert_count', pg_catalog.count(*) filter (where sc.stage = 'CLOSED_NO_CONVERT')::integer,
        'pending_reconcile_count', (
          select pg_catalog.count(*)::integer
            from public.crm_conversions cv
           where cv.status = 'PENDING_RECONCILE'
             and cv.care_cycle_id in (select x.care_cycle_id from scoped_cycles x)
        ),
        'conversion_rate_pct', case
          when pg_catalog.count(*) = 0 then 0
          else pg_catalog.round(
            (pg_catalog.count(*) filter (where sc.stage = 'CONVERTED' or cc.care_cycle_id is not null))::numeric * 100.0
            / pg_catalog.count(*)::numeric,
            2
          )
        end,
        'first_contacted_count', pg_catalog.count(*) filter (where sc.first_attempt_at is not null)::integer,
        'total_attempts_count', coalesce(pg_catalog.sum(coalesce(cac.attempt_count, 0)), 0)::integer,
        'scheduled_appointments_count', coalesce(pg_catalog.sum(coalesce(cap.scheduled_count, 0)), 0)::integer,
        'overdue_open_count', pg_catalog.count(*) filter (
          where sc.queue_state = 'ASSIGNED'
            and sc.next_action_due_at is not null
            and sc.next_action_due_at < v_now
        )::integer,
        'converted_new_lead_count', pg_catalog.count(*) filter (
          where (sc.stage = 'CONVERTED' or cc.care_cycle_id is not null)
            and sc.origin_channel in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OTHER')
        )::integer,
        'converted_recare_off_count', pg_catalog.count(*) filter (
          where (sc.stage = 'CONVERTED' or cc.care_cycle_id is not null)
            and sc.origin_channel = 'OFFBOARDING'
        )::integer
      )
      from scoped_cycles sc
      left join confirmed_cycles cc on cc.care_cycle_id = sc.care_cycle_id
      left join cycle_attempt_counts cac on cac.care_cycle_id = sc.care_cycle_id
      left join cycle_appt_counts cap on cap.care_cycle_id = sc.care_cycle_id
    ),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'source_channel', ch.source_channel,
          'lead_source_count', ch.lead_source_count,
          'cycle_count', ch.cycle_count,
          'converted_count', ch.converted_count,
          'conversion_rate_pct', case
            when ch.cycle_count = 0 then 0
            else pg_catalog.round(ch.converted_count::numeric * 100.0 / ch.cycle_count::numeric, 2)
          end
        )
        order by ch.cycle_count desc, ch.source_channel asc
      )
      from (
        select
          ss.source_channel,
          pg_catalog.count(ss.lead_source_id)::integer as lead_source_count,
          pg_catalog.count(distinct ss.care_cycle_id)::integer as cycle_count,
          pg_catalog.count(distinct cc.care_cycle_id)::integer as converted_count
        from scoped_sources ss
        left join confirmed_cycles cc on cc.care_cycle_id = ss.care_cycle_id
        group by ss.source_channel
      ) ch
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'campaign_id', cp.campaign_id,
          'campaign_code', cp.code,
          'campaign_name', cp.name,
          'lead_source_count', cp.lead_source_count,
          'cycle_count', cp.cycle_count,
          'converted_count', cp.converted_count,
          'conversion_rate_pct', case
            when cp.cycle_count = 0 then 0
            else pg_catalog.round(cp.converted_count::numeric * 100.0 / cp.cycle_count::numeric, 2)
          end
        )
        order by cp.cycle_count desc, cp.code asc
      )
      from (
        select
          cm.campaign_id,
          cm.code,
          cm.name,
          pg_catalog.count(ss.lead_source_id)::integer as lead_source_count,
          pg_catalog.count(distinct ss.care_cycle_id)::integer as cycle_count,
          pg_catalog.count(distinct cc.care_cycle_id)::integer as converted_count
        from scoped_sources ss
        join public.crm_campaigns cm on cm.campaign_id = ss.campaign_id
        left join confirmed_cycles cc on cc.care_cycle_id = ss.care_cycle_id
        group by cm.campaign_id, cm.code, cm.name
      ) cp
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'app_user_id', st.staff_app_user_id,
          'display_name', st.display_name,
          'assigned_cycle_count', st.assigned_cycle_count,
          'meaningful_touched_count', st.meaningful_touched_count,
          'converted_count', st.converted_count,
          'conversion_rate_pct', case
            when st.assigned_cycle_count = 0 then 0
            else pg_catalog.round(st.converted_count::numeric * 100.0 / st.assigned_cycle_count::numeric, 2)
          end,
          'first_contacted_count', st.first_contacted_count,
          'total_attempts_count', st.total_attempts_count,
          'scheduled_appointments_count', st.scheduled_appointments_count,
          'overdue_open_count', st.overdue_open_count,
          'converted_new_lead_count', st.converted_new_lead_count,
          'converted_recare_off_count', st.converted_recare_off_count
        )
        order by st.converted_count desc, st.assigned_cycle_count desc, st.display_name asc
      )
      from (
        select
          coalesce(cc.marketing_owner_app_user_id, sc.assigned_app_user_id) as staff_app_user_id,
          public.crm__internal_resolve_user_display_name(u.app_user_id) as display_name,
          pg_catalog.count(distinct sc.care_cycle_id)::integer as assigned_cycle_count,
          pg_catalog.count(distinct sc.care_cycle_id) filter (where sc.last_meaningful_touch_at is not null)::integer as meaningful_touched_count,
          pg_catalog.count(distinct cc.care_cycle_id)::integer as converted_count,
          pg_catalog.count(distinct sc.care_cycle_id) filter (where sc.first_attempt_at is not null)::integer as first_contacted_count,
          coalesce(pg_catalog.sum(coalesce(cac.attempt_count, 0)), 0)::integer as total_attempts_count,
          coalesce(pg_catalog.sum(coalesce(cap.scheduled_count, 0)), 0)::integer as scheduled_appointments_count,
          pg_catalog.count(distinct sc.care_cycle_id) filter (
            where sc.queue_state = 'ASSIGNED'
              and sc.next_action_due_at is not null
              and sc.next_action_due_at < v_now
          )::integer as overdue_open_count,
          pg_catalog.count(distinct sc.care_cycle_id) filter (
            where (sc.stage = 'CONVERTED' or cc.care_cycle_id is not null)
              and sc.origin_channel in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OTHER')
          )::integer as converted_new_lead_count,
          pg_catalog.count(distinct sc.care_cycle_id) filter (
            where (sc.stage = 'CONVERTED' or cc.care_cycle_id is not null)
              and sc.origin_channel = 'OFFBOARDING'
          )::integer as converted_recare_off_count
        from scoped_cycles sc
        left join confirmed_cycles cc on cc.care_cycle_id = sc.care_cycle_id
        left join cycle_attempt_counts cac on cac.care_cycle_id = sc.care_cycle_id
        left join cycle_appt_counts cap on cap.care_cycle_id = sc.care_cycle_id
        join public.direct_entry_app_users u
          on u.app_user_id = coalesce(cc.marketing_owner_app_user_id, sc.assigned_app_user_id)
        where coalesce(cc.marketing_owner_app_user_id, sc.assigned_app_user_id) is not null
          and (not v_is_branch_scoped or public.crm__internal_user_in_branches(u.app_user_id, v_managed_branch_ids))
        group by coalesce(cc.marketing_owner_app_user_id, sc.assigned_app_user_id), u.app_user_id
      ) st
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'project_id', pr.project_id,
          'project_name', pr.display_name,
          'cycle_count', pr.cycle_count,
          'converted_count', pr.converted_count,
          'conversion_rate_pct', case
            when pr.cycle_count = 0 then 0
            else pg_catalog.round(pr.converted_count::numeric * 100.0 / pr.cycle_count::numeric, 2)
          end
        )
        order by pr.cycle_count desc, pr.project_id asc
      )
      from (
        select
          sc.target_project_id as project_id,
          coalesce(p.display_name, sc.target_project_id) as display_name,
          pg_catalog.count(distinct sc.care_cycle_id)::integer as cycle_count,
          pg_catalog.count(distinct cc.care_cycle_id)::integer as converted_count
        from scoped_cycles sc
        left join confirmed_cycles cc on cc.care_cycle_id = sc.care_cycle_id
        left join public.direct_entry_projects p on p.project_id = sc.target_project_id
        where sc.target_project_id is not null
        group by sc.target_project_id, p.display_name
      ) pr
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'tag_id', tg.tag_id,
          'code', tg.code,
          'label', tg.label,
          'color_key', tg.color_key,
          'cycle_count', tg.cycle_count,
          'converted_count', tg.converted_count,
          'conversion_rate_pct', case
            when tg.cycle_count = 0 then 0
            else pg_catalog.round(tg.converted_count::numeric * 100.0 / tg.cycle_count::numeric, 2)
          end
        )
        order by tg.cycle_count desc, tg.sort_order asc, tg.code asc
      )
      from (
        select
          t.tag_id,
          t.code,
          t.label,
          t.color_key,
          t.sort_order,
          pg_catalog.count(distinct cct.care_cycle_id)::integer as cycle_count,
          pg_catalog.count(distinct sc.care_cycle_id) filter (
            where sc.stage = 'CONVERTED' or cc.care_cycle_id is not null
          )::integer as converted_count
        from public.crm_care_cycle_tags cct
        join public.crm_tags t on t.tag_id = cct.tag_id
        join scoped_cycles sc on sc.care_cycle_id = cct.care_cycle_id
        left join confirmed_cycles cc on cc.care_cycle_id = sc.care_cycle_id
        group by t.tag_id, t.code, t.label, t.color_key, t.sort_order
      ) tg
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'channel_account_id', caa.channel_account_id,
          'external_account_id', caa.external_account_id,
          'channel_name', caa.channel_name,
          'branch_id', caa.branch_id,
          'branch_name', caa.branch_name,
          'lead_source_count', caa.lead_source_count,
          'cycle_count', caa.cycle_count,
          'converted_count', caa.converted_count,
          'conversion_rate_pct', case
            when caa.cycle_count = 0 then 0
            else pg_catalog.round(caa.converted_count::numeric * 100.0 / caa.cycle_count::numeric, 2)
          end
        )
        order by caa.cycle_count desc, caa.channel_name asc
      )
      from (
        select
          ss.channel_account_id,
          coalesce(ca.external_account_id, ss.external_account_id) as external_account_id,
          coalesce(ca.display_name, ss.external_account_name, ss.external_account_id) as channel_name,
          coalesce(ca.branch_id, ss.source_branch_id) as branch_id,
          br.display_name as branch_name,
          pg_catalog.count(ss.lead_source_id)::integer as lead_source_count,
          pg_catalog.count(distinct ss.care_cycle_id)::integer as cycle_count,
          pg_catalog.count(distinct cc.care_cycle_id)::integer as converted_count
        from scoped_sources ss
        left join public.crm_channel_accounts ca
          on ca.channel_account_id = ss.channel_account_id
        left join public.attendance_branches br
          on br.branch_id = coalesce(ca.branch_id, ss.source_branch_id)
        left join confirmed_cycles cc
          on cc.care_cycle_id = ss.care_cycle_id
        where ss.channel_account_id is not null or ss.external_account_id is not null
        group by
          ss.channel_account_id,
          coalesce(ca.external_account_id, ss.external_account_id),
          coalesce(ca.display_name, ss.external_account_name, ss.external_account_id),
          coalesce(ca.branch_id, ss.source_branch_id),
          br.display_name
      ) caa
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'branch_id', brr.branch_id,
          'branch_code', brr.branch_code,
          'branch_name', brr.branch_name,
          'cycle_count', brr.cycle_count,
          'converted_count', brr.converted_count,
          'conversion_rate_pct', case
            when brr.cycle_count = 0 then 0
            else pg_catalog.round(brr.converted_count::numeric * 100.0 / brr.cycle_count::numeric, 2)
          end
        )
        order by brr.cycle_count desc, brr.branch_name asc
      )
      from (
        select
          sc.source_branch_id as branch_id,
          br.branch_code,
          coalesce(br.display_name, 'Chưa gắn chi nhánh') as branch_name,
          pg_catalog.count(distinct sc.care_cycle_id)::integer as cycle_count,
          pg_catalog.count(distinct cc.care_cycle_id)::integer as converted_count
        from scoped_cycles sc
        left join public.attendance_branches br on br.branch_id = sc.source_branch_id
        left join confirmed_cycles cc on cc.care_cycle_id = sc.care_cycle_id
        where sc.source_branch_id is not null
        group by sc.source_branch_id, br.branch_code, br.display_name
      ) brr
    ), '[]'::jsonb),
    (
      select pg_catalog.jsonb_build_object(
        'total_conversations', pg_catalog.count(*)::integer,
        'zalo_conversations', pg_catalog.count(*) filter (where sv.channel_kind = 'ZALO_OA')::integer,
        'facebook_conversations', pg_catalog.count(*) filter (where sv.channel_kind = 'FACEBOOK_PAGE')::integer,
        'phone_captured_count', pg_catalog.count(*) filter (where sv.has_phone = true)::integer,
        'sla_breached_open_count', pg_catalog.count(*) filter (
          where sv.waiting_agent_reply_since is not null
            and sv.waiting_agent_reply_since <= v_now - interval '10 minutes'
            and coalesce(sv.queue_state, 'OPEN') <> 'CLOSED'
        )::integer,
        'avg_first_response_seconds', pg_catalog.round(
          pg_catalog.avg(
            greatest(0, extract(epoch from (sv.first_agent_reply_at - sv.created_at)))
          ) filter (where sv.first_agent_reply_at is not null)
        )::integer
      )
      from scoped_conversations sv
    )
  into v_funnel, v_by_channel, v_by_campaign, v_by_staff, v_by_project, v_by_tag, v_by_channel_account, v_by_branch, v_omnichannel;

  with period_bot_sources as materialized (
    select
      ls.lead_source_id,
      ls.care_cycle_id,
      ls.source_channel,
      ls.entry_type,
      ls.ad_id,
      ls.ad_name,
      ls.adset_name,
      ls.fb_campaign_name,
      ls.metadata_confidence,
      ls.captured_at,
      coalesce(
        ls.channel_account_id,
        (
          select ca_ext.channel_account_id
            from public.crm_channel_accounts ca_ext
           where ca_ext.external_account_id = ls.external_account_id
             and ca_ext.channel_kind = case when ls.source_channel = 'ZALO_OA' then 'ZALO_OA' else 'FACEBOOK_PAGE' end
           limit 1
        ),
        case
          when ls.source_channel = 'ZALO_OA' and ls.external_account_id is null then (
            select ca_z.channel_account_id
              from public.crm_channel_accounts ca_z
             where ca_z.channel_kind = 'ZALO_OA'
               and ca_z.active = true
               and (not v_is_branch_scoped or ca_z.branch_id = any(v_managed_branch_ids))
             order by (ca_z.branch_id = coalesce(ls.source_branch_id, c.source_branch_id)) desc nulls last,
                      ca_z.created_at asc
             limit 1
          )
          else null
        end
      ) as resolved_channel_account_id,
      c.created_at as cycle_created_at,
      c.first_attempt_at,
      c.stage,
      exists (
        select 1
          from public.crm_appointments a
         where a.care_cycle_id = ls.care_cycle_id
           and a.status in ('SCHEDULED', 'COMPLETED')
      ) as has_appointment,
      (
        c.stage = 'CONVERTED'
        or exists (
          select 1
            from public.crm_conversions cv
           where cv.care_cycle_id = ls.care_cycle_id
             and cv.status = 'CONFIRMED'
        )
      ) as is_converted
    from public.crm_lead_sources ls
    join public.crm_care_cycles c
      on c.care_cycle_id = ls.care_cycle_id
    left join public.crm_channel_accounts ca
      on ca.channel_account_id = ls.channel_account_id
    where (ls.captured_at at time zone 'Asia/Ho_Chi_Minh')::date between v_date_from and v_date_to
      and ls.source_channel in ('FACEBOOK', 'ZALO_OA')
      and (v_channel is null or ls.source_channel = v_channel)
      and (
        not v_is_branch_scoped
        or coalesce(ls.source_branch_id, c.source_branch_id, ca.branch_id) = any(v_managed_branch_ids)
      )
      and (p_campaign_id is null or ls.campaign_id = p_campaign_id)
      and (v_project_id is null or c.target_project_id = v_project_id)
  ),
  all_time_channel_latest as materialized (
    select
      ca0.channel_account_id,
      max(ls0.captured_at) as latest_captured_at
    from public.crm_channel_accounts ca0
    left join public.crm_lead_sources ls0
      on ls0.source_channel in ('FACEBOOK', 'ZALO_OA')
     and (
       ls0.channel_account_id = ca0.channel_account_id
       or (
         ls0.channel_account_id is null
         and ls0.external_account_id = ca0.external_account_id
         and ca0.channel_kind = case when ls0.source_channel = 'ZALO_OA' then 'ZALO_OA' else 'FACEBOOK_PAGE' end
       )
       or (
         ls0.channel_account_id is null
         and ls0.external_account_id is null
         and ls0.source_channel = 'ZALO_OA'
         and ca0.channel_kind = 'ZALO_OA'
       )
     )
    where ca0.active = true
      and (not v_is_branch_scoped or ca0.branch_id = any(v_managed_branch_ids))
    group by ca0.channel_account_id
  ),
  fb_campaign_rows as materialized (
    select
      coalesce(
        nullif(pg_catalog.btrim(pbs.fb_campaign_name), ''),
        nullif(pg_catalog.btrim(pbs.ad_name), ''),
        'Quảng cáo #' || nullif(pg_catalog.btrim(pbs.ad_id), ''),
        'Chưa rõ chiến dịch'
      ) as campaign_label,
      nullif(pg_catalog.btrim(pbs.fb_campaign_name), '') as fb_campaign_name,
      nullif(pg_catalog.btrim(pbs.adset_name), '') as adset_name,
      nullif(pg_catalog.btrim(pbs.ad_name), '') as ad_name,
      pbs.metadata_confidence,
      pbs.care_cycle_id,
      pbs.first_attempt_at,
      pbs.has_appointment,
      pbs.stage,
      pbs.is_converted,
      pbs.captured_at
    from period_bot_sources pbs
    where pbs.source_channel = 'FACEBOOK'
      and (
        pbs.entry_type in ('CLICK_TO_MESSENGER', 'LEAD_FORM')
        or nullif(pg_catalog.btrim(pbs.fb_campaign_name), '') is not null
        or nullif(pg_catalog.btrim(pbs.ad_id), '') is not null
      )
  )
  select
    (
      select pg_catalog.jsonb_build_object(
        'total_captures', pg_catalog.count(*)::integer,
        'unique_cycles_count', pg_catalog.count(distinct pbs.care_cycle_id)::integer,
        'new_cycles_count', pg_catalog.count(distinct pbs.care_cycle_id) filter (
          where (pbs.cycle_created_at at time zone 'Asia/Ho_Chi_Minh')::date between v_date_from and v_date_to
        )::integer,
        'reengaged_cycles_count', pg_catalog.count(distinct pbs.care_cycle_id) filter (
          where (pbs.cycle_created_at at time zone 'Asia/Ho_Chi_Minh')::date < v_date_from
        )::integer,
        'facebook_captures', pg_catalog.count(*) filter (where pbs.source_channel = 'FACEBOOK')::integer,
        'zalo_oa_captures', pg_catalog.count(*) filter (where pbs.source_channel = 'ZALO_OA')::integer,
        'click_to_messenger_count', pg_catalog.count(*) filter (where pbs.entry_type = 'CLICK_TO_MESSENGER')::integer,
        'lead_form_count', pg_catalog.count(*) filter (where pbs.entry_type = 'LEAD_FORM')::integer,
        'comment_count', pg_catalog.count(*) filter (where pbs.entry_type = 'COMMENT')::integer,
        'organic_inbox_count', pg_catalog.count(*) filter (
          where pbs.source_channel = 'FACEBOOK'
            and coalesce(pbs.entry_type, 'ORGANIC_INBOX') = 'ORGANIC_INBOX'
        )::integer,
        'full_ads_metadata_count', pg_catalog.count(*) filter (where pbs.metadata_confidence = 'FULL')::integer,
        'id_only_ads_metadata_count', pg_catalog.count(*) filter (where pbs.metadata_confidence = 'ID_ONLY')::integer,
        'first_contacted_count', pg_catalog.count(distinct pbs.care_cycle_id) filter (
          where pbs.first_attempt_at is not null
        )::integer,
        'scheduled_appointments_count', pg_catalog.count(distinct pbs.care_cycle_id) filter (
          where pbs.has_appointment or pbs.stage in ('INTERVIEW_SCHEDULED', 'PENDING_INTAKE', 'CONVERTED')
        )::integer,
        'converted_count', pg_catalog.count(distinct pbs.care_cycle_id) filter (where pbs.is_converted)::integer,
        'conversion_rate_pct', case
          when pg_catalog.count(distinct pbs.care_cycle_id) = 0 then 0
          else pg_catalog.round(
            (pg_catalog.count(distinct pbs.care_cycle_id) filter (where pbs.is_converted))::numeric * 100.0
            / (pg_catalog.count(distinct pbs.care_cycle_id))::numeric,
            2
          )
        end,
        'latest_captured_at', max(pbs.captured_at)
      )
      from period_bot_sources pbs
    ),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'channel_account_id', row_ca.channel_account_id,
          'channel_kind', row_ca.channel_kind,
          'external_account_id', row_ca.external_account_id,
          'channel_name', row_ca.channel_name,
          'branch_id', row_ca.branch_id,
          'branch_code', row_ca.branch_code,
          'branch_name', row_ca.branch_name,
          'capture_count', row_ca.capture_count,
          'unique_cycles_count', row_ca.unique_cycles_count,
          'new_cycles_count', row_ca.new_cycles_count,
          'click_to_messenger_count', row_ca.click_to_messenger_count,
          'lead_form_count', row_ca.lead_form_count,
          'comment_count', row_ca.comment_count,
          'organic_inbox_count', row_ca.organic_inbox_count,
          'full_ads_metadata_count', row_ca.full_ads_metadata_count,
          'id_only_ads_metadata_count', row_ca.id_only_ads_metadata_count,
          'first_contacted_count', row_ca.first_contacted_count,
          'scheduled_appointments_count', row_ca.scheduled_appointments_count,
          'converted_count', row_ca.converted_count,
          'conversion_rate_pct', case
            when row_ca.unique_cycles_count = 0 then 0
            else pg_catalog.round(row_ca.converted_count::numeric * 100.0 / row_ca.unique_cycles_count::numeric, 2)
          end,
          'period_latest_captured_at', row_ca.period_latest_captured_at,
          'latest_captured_at', row_ca.latest_captured_at
        )
        order by row_ca.capture_count desc, row_ca.latest_captured_at desc nulls last, row_ca.channel_name asc
      )
      from (
        select
          ca.channel_account_id,
          ca.channel_kind,
          ca.external_account_id,
          ca.display_name as channel_name,
          ca.branch_id,
          br.branch_code,
          br.display_name as branch_name,
          pg_catalog.count(pbs.lead_source_id)::integer as capture_count,
          pg_catalog.count(distinct pbs.care_cycle_id)::integer as unique_cycles_count,
          pg_catalog.count(distinct pbs.care_cycle_id) filter (
            where (pbs.cycle_created_at at time zone 'Asia/Ho_Chi_Minh')::date between v_date_from and v_date_to
          )::integer as new_cycles_count,
          pg_catalog.count(pbs.lead_source_id) filter (where pbs.entry_type = 'CLICK_TO_MESSENGER')::integer as click_to_messenger_count,
          pg_catalog.count(pbs.lead_source_id) filter (where pbs.entry_type = 'LEAD_FORM')::integer as lead_form_count,
          pg_catalog.count(pbs.lead_source_id) filter (where pbs.entry_type = 'COMMENT')::integer as comment_count,
          pg_catalog.count(pbs.lead_source_id) filter (
            where pbs.source_channel = 'FACEBOOK'
              and coalesce(pbs.entry_type, 'ORGANIC_INBOX') = 'ORGANIC_INBOX'
          )::integer as organic_inbox_count,
          pg_catalog.count(pbs.lead_source_id) filter (where pbs.metadata_confidence = 'FULL')::integer as full_ads_metadata_count,
          pg_catalog.count(pbs.lead_source_id) filter (where pbs.metadata_confidence = 'ID_ONLY')::integer as id_only_ads_metadata_count,
          pg_catalog.count(distinct pbs.care_cycle_id) filter (where pbs.first_attempt_at is not null)::integer as first_contacted_count,
          pg_catalog.count(distinct pbs.care_cycle_id) filter (
            where pbs.has_appointment or pbs.stage in ('INTERVIEW_SCHEDULED', 'PENDING_INTAKE', 'CONVERTED')
          )::integer as scheduled_appointments_count,
          pg_catalog.count(distinct pbs.care_cycle_id) filter (where pbs.is_converted)::integer as converted_count,
          max(pbs.captured_at) as period_latest_captured_at,
          atl.latest_captured_at
        from public.crm_channel_accounts ca
        left join public.attendance_branches br
          on br.branch_id = ca.branch_id
        left join period_bot_sources pbs
          on pbs.resolved_channel_account_id = ca.channel_account_id
        left join all_time_channel_latest atl
          on atl.channel_account_id = ca.channel_account_id
        where ca.active = true
          and (not v_is_branch_scoped or ca.branch_id = any(v_managed_branch_ids))
          and (
            v_channel is null
            or (case when ca.channel_kind = 'ZALO_OA' then 'ZALO_OA' else 'FACEBOOK' end) = v_channel
          )
        group by
          ca.channel_account_id,
          ca.channel_kind,
          ca.external_account_id,
          ca.display_name,
          ca.branch_id,
          br.branch_code,
          br.display_name,
          atl.latest_captured_at
      ) row_ca
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'campaign_label', fc.campaign_label,
          'fb_campaign_name', fc.fb_campaign_name,
          'adset_name', fc.adset_name,
          'ad_name', fc.ad_name,
          'metadata_confidence', fc.metadata_confidence,
          'capture_count', fc.capture_count,
          'unique_cycles_count', fc.unique_cycles_count,
          'first_contacted_count', fc.first_contacted_count,
          'scheduled_appointments_count', fc.scheduled_appointments_count,
          'converted_count', fc.converted_count,
          'conversion_rate_pct', case
            when fc.unique_cycles_count = 0 then 0
            else pg_catalog.round(fc.converted_count::numeric * 100.0 / fc.unique_cycles_count::numeric, 2)
          end,
          'latest_captured_at', fc.latest_captured_at
        )
        order by fc.capture_count desc, fc.converted_count desc, fc.campaign_label asc
      )
      from (
        select
          fcr.campaign_label,
          max(fcr.fb_campaign_name) as fb_campaign_name,
          (array_agg(fcr.adset_name order by fcr.captured_at desc) filter (where fcr.adset_name is not null))[1] as adset_name,
          (array_agg(fcr.ad_name order by fcr.captured_at desc) filter (where fcr.ad_name is not null))[1] as ad_name,
          case
            when bool_or(fcr.metadata_confidence = 'FULL') then 'FULL'
            when bool_or(fcr.metadata_confidence = 'ID_ONLY') then 'ID_ONLY'
            else 'NONE'
          end as metadata_confidence,
          pg_catalog.count(*)::integer as capture_count,
          pg_catalog.count(distinct fcr.care_cycle_id)::integer as unique_cycles_count,
          pg_catalog.count(distinct fcr.care_cycle_id) filter (where fcr.first_attempt_at is not null)::integer as first_contacted_count,
          pg_catalog.count(distinct fcr.care_cycle_id) filter (
            where fcr.has_appointment or fcr.stage in ('INTERVIEW_SCHEDULED', 'PENDING_INTAKE', 'CONVERTED')
          )::integer as scheduled_appointments_count,
          pg_catalog.count(distinct fcr.care_cycle_id) filter (where fcr.is_converted)::integer as converted_count,
          max(fcr.captured_at) as latest_captured_at
        from fb_campaign_rows fcr
        group by fcr.campaign_label
        order by pg_catalog.count(*) desc,
                 pg_catalog.count(distinct fcr.care_cycle_id) filter (where fcr.is_converted) desc,
                 fcr.campaign_label asc
        limit 30
      ) fc
    ), '[]'::jsonb)
  into v_bot_performance, v_bot_by_channel_account, v_bot_by_fb_campaign;

  return pg_catalog.jsonb_build_object(
    'date_from', v_date_from,
    'date_to', v_date_to,
    'funnel', v_funnel,
    'by_source_channel', v_by_channel,
    'by_campaign', v_by_campaign,
    'by_mkt_staff', v_by_staff,
    'by_project', v_by_project,
    'by_tag', v_by_tag,
    'by_channel_account', v_by_channel_account,
    'by_branch', v_by_branch,
    'omnichannel', v_omnichannel,
    'bot_performance', v_bot_performance,
    'bot_by_channel_account', v_bot_by_channel_account,
    'bot_by_fb_campaign', v_bot_by_fb_campaign
  );
end;
$function$;

revoke all on function public.crm_get_analytics_summary_v1(
  uuid, uuid, date, date, text, uuid, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_get_analytics_summary_v1(
  uuid, uuid, date, date, text, uuid, text
) to service_role;

commit;
