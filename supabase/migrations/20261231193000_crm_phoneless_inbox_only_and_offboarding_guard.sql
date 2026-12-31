-- =============================================================================
-- Migration: CRM phone-less inbox-only guard, branch-scoped webhook routing,
--            and Option A phone-less offboarding guard
--   1. public.crm_ingest_webhook_event_v1:
--      - Keep phone-less OA/FB conversations strictly in Omnichannel Inbox
--        (do NOT create crm_care_cycles / do NOT auto-dispatch to Telesale).
--      - Resolve branch/channel routing via crm__internal_resolve_channel_routing
--        and persist source_channel_account_id, source_branch_id,
--        source_external_account_id, source_external_account_name on cycles
--        and crm_lead_sources (prevents cross-branch leakage).
--   2. public.crm_attach_phone_to_social_contact_v1:
--      - Persist channel account & branch provenance when creating/updating
--        care cycles after attaching a phone inside Omnichannel Inbox.
--   3. public.crm__internal_trg_employment_status_offboarding():
--      - Option A: Skip creating CRM / Kho Lead chung cycles when offboarding
--        worker has no valid phone number (preserves ON return-to-work & DNC
--        leave-reason exclusion handling).
-- =============================================================================

begin;

-- SECTION 1: crm_ingest_webhook_event_v1
create or replace function public.crm_ingest_webhook_event_v1(
  p_channel_kind text,
  p_external_account_id text,
  p_external_user_id text,
  p_sender_kind text,
  p_content_type text default 'TEXT',
  p_provider_msg_id text default null,
  p_body_text text default null,
  p_attachment_meta jsonb default '{}'::jsonb,
  p_external_display_name text default null,
  p_external_avatar_url text default null,
  p_explicit_phone text default null,
  p_tracking_ref text default null,
  p_echo_app_id text default null,
  p_event_at timestamptz default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_event_at timestamptz := coalesce(p_event_at, v_now);
  v_channel_kind text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_channel_kind, '')));
  v_ext_account_id text := nullif(pg_catalog.btrim(p_external_account_id), '');
  v_ext_user_id text := nullif(pg_catalog.btrim(p_external_user_id), '');
  v_sender_kind text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_sender_kind, '')));
  v_content_type text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_content_type, 'TEXT')));
  v_provider_msg_id text := nullif(pg_catalog.btrim(p_provider_msg_id), '');
  v_body_text text := nullif(pg_catalog.left(pg_catalog.btrim(p_body_text), 4000), '');
  v_attach jsonb := coalesce(p_attachment_meta, '{}'::jsonb);
  v_raw_display_name text;
  v_display_name text;
  v_avatar_url text := nullif(pg_catalog.left(pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(p_external_avatar_url, ''), '[\x00-\x1F\x7F]+', '', 'g')), 1000), '');
  v_tracking_ref text := nullif(pg_catalog.btrim(p_tracking_ref), '');
  v_source_channel text;
  v_free_interval interval;
  v_account public.crm_channel_accounts%rowtype;
  v_conv public.crm_conversations%rowtype;
  v_existing_msg public.crm_conversation_messages%rowtype;
  v_explicit_phone text := null;
  v_freetext_phone text := null;
  v_extracted_phone text := null;
  v_phone_from_freetext boolean := false;
  v_freetext_phone_isolated boolean := false;
  v_ref_uuid_text text;
  v_ref_uuid uuid;
  v_ref_contact_id uuid := null;
  v_phone_contact_id uuid := null;
  v_phone_is_shared boolean := false;
  v_target_contact_id uuid := null;
  v_old_contact_id uuid := null;
  v_old_cycle public.crm_care_cycles%rowtype;
  v_target_cycle public.crm_care_cycles%rowtype;
  v_final_contact public.crm_contacts%rowtype;
  v_final_cycle public.crm_care_cycles%rowtype;
  v_policy public.crm_policy_settings%rowtype;
  v_telesale_id uuid := null;
  v_routing jsonb := null;
  v_routing_mode text := 'GLOBAL_TELESALE';
  v_source_branch_id uuid := null;
  v_candidate_ids uuid[] := null;
  v_merged_contact boolean := false;
  v_prot_expires timestamptz;
  v_has_phone boolean := false;
  v_phone_newly_captured boolean := false;
  v_body_folded text := '';
  v_keyword_hit boolean := false;
  v_new_turns integer := 0;
  v_trigger_attention boolean := false;
  v_preview text;
  v_msg_id uuid;
  v_stored_sender_kind text;
  v_stored_sender_name text;
  v_name_norm text;
  v_name_folded text;
  v_eff_mode text;
begin
  if v_channel_kind not in ('ZALO_OA', 'FACEBOOK_PAGE') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_ext_account_id is null or pg_catalog.char_length(v_ext_account_id) > 128 or v_ext_account_id ~ '[\x00-\x1F\x7F]' then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_ext_user_id is null or pg_catalog.char_length(v_ext_user_id) > 160 or v_ext_user_id ~ '[\x00-\x1F\x7F]' then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_sender_kind not in ('INBOUND_CUSTOMER', 'OUTBOUND_BOT', 'OUTBOUND_AGENT', 'SYSTEM_EVENT') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_content_type not in ('TEXT', 'IMAGE', 'FILE', 'STICKER', 'ZNS_INVITE', 'POSTBACK') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_provider_msg_id is not null and (pg_catalog.char_length(v_provider_msg_id) > 200 or v_provider_msg_id ~ '[\x00-\x1F\x7F]') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if pg_catalog.jsonb_typeof(v_attach) <> 'object' then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  select ca.*
    into v_account
    from public.crm_channel_accounts ca
   where ca.channel_kind = v_channel_kind
     and ca.external_account_id = v_ext_account_id;

  if not found then
    raise exception 'CHANNEL_ACCOUNT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if not v_account.active then
    return pg_catalog.jsonb_build_object(
      'deduplicated', false,
      'ignored', true,
      'reason', 'CHANNEL_INACTIVE',
      'channel_account_id', v_account.channel_account_id
    );
  end if;

  v_source_channel := case when v_channel_kind = 'ZALO_OA' then 'ZALO_OA' else 'FACEBOOK' end;
  v_free_interval := case when v_channel_kind = 'ZALO_OA' then interval '48 hours' else interval '24 hours' end;

  v_raw_display_name := nullif(
    pg_catalog.left(
      pg_catalog.btrim(
        pg_catalog.regexp_replace(
          pg_catalog.regexp_replace(coalesce(p_external_display_name, ''), '[\x00-\x1F\x7F]+', ' ', 'g'),
          '\s+',
          ' ',
          'g'
        )
      ),
      160
    ),
    ''
  );
  v_display_name := coalesce(
    v_raw_display_name,
    'Khách ' || case when v_channel_kind = 'ZALO_OA' then 'Zalo ' else 'Facebook ' end || pg_catalog.right(v_ext_user_id, 6)
  );

  v_preview := case
    when v_body_text is not null then
      pg_catalog.left(
        pg_catalog.btrim(
          pg_catalog.regexp_replace(
            pg_catalog.regexp_replace(v_body_text, '[\x00-\x1F\x7F]+', ' ', 'g'),
            '\s+',
            ' ',
            'g'
          )
        ),
        280
      )
    when v_content_type = 'IMAGE' then '[Hình ảnh]'
    when v_content_type = 'FILE' then '[Tệp đính kèm]'
    when v_content_type = 'STICKER' then '[Nhãn dán]'
    when v_content_type = 'ZNS_INVITE' then '[Lời mời ZNS]'
    when v_content_type = 'POSTBACK' then '[Tương tác nút bấm]'
    else '[Tin nhắn]'
  end;

  -- Extract phone & resolve tracking ref BEFORE locking so advisory lock order is deterministic
  if v_sender_kind in ('INBOUND_CUSTOMER', 'SYSTEM_EVENT') then
    v_explicit_phone := public.crm__internal_normalize_phone(p_explicit_phone);
    if v_explicit_phone is null and v_sender_kind = 'INBOUND_CUSTOMER' then
      v_freetext_phone := public.crm__internal_extract_first_vn_phone(v_body_text);
    end if;
    v_extracted_phone := coalesce(v_explicit_phone, v_freetext_phone);
    v_phone_from_freetext := (v_explicit_phone is null and v_freetext_phone is not null);

    if v_tracking_ref is not null then
      if v_tracking_ref ~* '^apply_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        v_ref_uuid_text := pg_catalog.substr(v_tracking_ref, 7);
        v_ref_uuid := v_ref_uuid_text::uuid;
        select ls.contact_id
          into v_ref_contact_id
          from public.crm_lead_sources ls
         where ls.application_id = v_ref_uuid
         order by ls.captured_at desc
         limit 1;
        if v_ref_contact_id is null and v_extracted_phone is null then
          select public.crm__internal_normalize_phone(a.applicant_phone)
            into v_extracted_phone
            from public.recruitment_job_applications a
           where a.application_id = v_ref_uuid;
          if v_extracted_phone is not null then
            v_phone_from_freetext := false;
          end if;
        end if;
      elsif v_tracking_ref ~* '^contact_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        v_ref_uuid_text := pg_catalog.substr(v_tracking_ref, 9);
        v_ref_uuid := v_ref_uuid_text::uuid;
        select ct.contact_id
          into v_ref_contact_id
          from public.crm_contacts ct
         where ct.contact_id = v_ref_uuid;
      elsif v_tracking_ref ~* '^cycle_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        v_ref_uuid_text := pg_catalog.substr(v_tracking_ref, 7);
        v_ref_uuid := v_ref_uuid_text::uuid;
        select c.contact_id
          into v_ref_contact_id
          from public.crm_care_cycles c
         where c.care_cycle_id = v_ref_uuid;
      end if;
    end if;
  end if;

  -- Canonical Lock Order: (1) conv_ext -> (2) phone -> (3) crm_conversations -> (4) crm_contacts -> (5) crm_care_cycles
  perform pg_catalog.pg_advisory_xact_lock(
    public.crm__internal_lock_key('conv_ext:' || v_account.channel_account_id::text || ':' || v_ext_user_id)
  );
  if v_extracted_phone is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      public.crm__internal_lock_key('phone:' || v_extracted_phone)
    );
  end if;

  select cv.*
    into v_conv
    from public.crm_conversations cv
   where cv.channel_account_id = v_account.channel_account_id
     and cv.external_user_id = v_ext_user_id
   for update;

  -- Idempotent dedup & echo reconciliation on (conversation_id, provider_msg_id)
  if v_conv.conversation_id is not null and v_provider_msg_id is not null then
    select m.*
      into v_existing_msg
      from public.crm_conversation_messages m
     where m.conversation_id = v_conv.conversation_id
       and m.provider_msg_id = v_provider_msg_id;

    if found then
      if v_sender_kind in ('OUTBOUND_BOT', 'OUTBOUND_AGENT')
         and v_existing_msg.sender_kind in ('OUTBOUND_AGENT', 'OUTBOUND_ZNS') then
        if v_existing_msg.delivery_status = 'SENT' then
          update public.crm_conversation_messages m
             set delivery_status = 'DELIVERED',
                 error_code = null
           where m.message_id = v_existing_msg.message_id;
        end if;

        return pg_catalog.jsonb_build_object(
          'deduplicated', true,
          'echo_upgraded', (v_existing_msg.delivery_status = 'SENT'),
          'conversation_id', v_conv.conversation_id,
          'contact_id', v_conv.contact_id,
          'care_cycle_id', v_conv.care_cycle_id,
          'message_id', v_existing_msg.message_id,
          'sender_kind', v_existing_msg.sender_kind,
          'has_phone', v_conv.has_phone,
          'phone_captured', false,
          'merged_contact', false
        );
      end if;

      return pg_catalog.jsonb_build_object(
        'deduplicated', true,
        'echo_upgraded', false,
        'conversation_id', v_conv.conversation_id,
        'contact_id', v_conv.contact_id,
        'care_cycle_id', v_conv.care_cycle_id,
        'message_id', v_existing_msg.message_id,
        'sender_kind', v_existing_msg.sender_kind,
        'has_phone', v_conv.has_phone,
        'phone_captured', false,
        'merged_contact', false
      );
    end if;
  end if;

  -- Branch A: NEW Echo not written by BI CRM -> store as OUTBOUND_BOT
  if v_sender_kind in ('OUTBOUND_BOT', 'OUTBOUND_AGENT') then
    v_stored_sender_kind := 'OUTBOUND_BOT';
    v_stored_sender_name := 'Bot Trợ lý OA';

    if v_conv.conversation_id is null then
      v_name_norm := public.worker_identity_normalize_name(v_display_name);
      v_name_folded := public.crm__internal_fold_vietnamese(v_display_name);

      insert into public.crm_contacts (
        full_name, full_name_norm, full_name_folded, created_at, updated_at
      ) values (
        v_display_name, v_name_norm, v_name_folded, v_event_at, v_event_at
      ) returning * into v_final_contact;

      insert into public.crm_conversations (
        channel_account_id, external_user_id, contact_id, care_cycle_id,
        external_display_name, external_avatar_url, has_phone,
        handover_mode, last_outbound_at, last_message_preview, last_message_at,
        created_at, updated_at
      ) values (
        v_account.channel_account_id, v_ext_user_id, v_final_contact.contact_id, null,
        v_display_name, v_avatar_url, false,
        'BOT_ACTIVE', v_event_at, v_preview, v_event_at,
        v_event_at, v_event_at
      ) returning * into v_conv;
    else
      update public.crm_conversations cv
         set last_outbound_at = greatest(coalesce(cv.last_outbound_at, v_event_at), v_event_at),
             last_message_preview = v_preview,
             last_message_at = greatest(cv.last_message_at, v_event_at),
             version = cv.version + 1
       where cv.conversation_id = v_conv.conversation_id
       returning * into v_conv;
    end if;

    insert into public.crm_conversation_messages (
      conversation_id, provider_msg_id, sender_kind, sender_display_name,
      content_type, body_text, attachment_meta, delivery_status, created_at
    ) values (
      v_conv.conversation_id, v_provider_msg_id, v_stored_sender_kind, v_stored_sender_name,
      v_content_type, v_body_text,
      case
        when p_echo_app_id is not null and pg_catalog.btrim(p_echo_app_id) <> ''
          then v_attach || pg_catalog.jsonb_build_object('echo_app_id', pg_catalog.btrim(p_echo_app_id))
        else v_attach
      end,
      'DELIVERED', v_event_at
    ) returning message_id into v_msg_id;

    v_eff_mode := case
      when v_conv.handover_mode = 'HUMAN_TALKING' and v_conv.human_active_until is not null and v_conv.human_active_until > v_now
        then 'HUMAN_TALKING'
      else 'BOT_ACTIVE'
    end;

    return pg_catalog.jsonb_build_object(
      'deduplicated', false,
      'echo_upgraded', false,
      'conversation_id', v_conv.conversation_id,
      'contact_id', v_conv.contact_id,
      'care_cycle_id', v_conv.care_cycle_id,
      'message_id', v_msg_id,
      'sender_kind', v_stored_sender_kind,
      'has_phone', v_conv.has_phone,
      'phone_captured', false,
      'merged_contact', false,
      'needs_human_attention', v_conv.needs_human_attention,
      'handover_mode', v_conv.handover_mode,
      'effective_handover_mode', v_eff_mode
    );
  end if;

  -- Branch B: INBOUND_CUSTOMER or SYSTEM_EVENT
  if v_extracted_phone is not null then
    select cp.contact_id
      into v_phone_contact_id
      from public.crm_contact_phones cp
      left join public.crm_care_cycles c
        on c.contact_id = cp.contact_id
       and c.queue_state in ('QUEUED', 'ASSIGNED')
     where cp.phone_normalized = v_extracted_phone
       and cp.active = true
       and cp.is_shared_phone = false
     order by (c.queue_state = 'ASSIGNED') desc, (c.queue_state = 'QUEUED') desc, cp.created_at asc
     limit 1;

    if v_phone_contact_id is null then
      select exists (
        select 1 from public.crm_contact_phones cp
         where cp.phone_normalized = v_extracted_phone
           and cp.active = true
           and cp.is_shared_phone = true
      ) into v_phone_is_shared;

      if v_phone_is_shared then
        select cp.contact_id
          into v_phone_contact_id
          from public.crm_contact_phones cp
          join public.crm_contacts ct on ct.contact_id = cp.contact_id
          left join public.crm_care_cycles c
            on c.contact_id = cp.contact_id
           and c.queue_state in ('QUEUED', 'ASSIGNED')
         where cp.phone_normalized = v_extracted_phone
           and cp.active = true
           and ct.full_name_folded = public.crm__internal_fold_vietnamese(coalesce(v_conv.external_display_name, v_display_name))
         order by (c.queue_state = 'ASSIGNED') desc, (c.queue_state = 'QUEUED') desc, ct.created_at asc
         limit 1;
      end if;
    end if;

    -- SEC-12: Unverified free-text phone MUST NOT auto-supersede/hijack a contact
    -- that already has a different external_user_id conversation or an active ASSIGNED cycle.
    if v_phone_from_freetext
       and v_phone_contact_id is not null
       and (v_conv.conversation_id is null or v_conv.contact_id <> v_phone_contact_id) then
      if exists (
        select 1
          from public.crm_conversations cv_other
         where cv_other.contact_id = v_phone_contact_id
           and (
             cv_other.external_user_id is distinct from v_ext_user_id
             or cv_other.channel_account_id is distinct from v_account.channel_account_id
           )
      ) or exists (
        select 1
          from public.crm_care_cycles cy_act
         where cy_act.contact_id = v_phone_contact_id
           and cy_act.queue_state = 'ASSIGNED'
           and not coalesce(cy_act.archived_to_stop_care, false)
      ) then
        v_freetext_phone_isolated := true;
        v_phone_contact_id := null;
      end if;
    end if;
  end if;

  v_target_contact_id := coalesce(v_phone_contact_id, v_ref_contact_id);

  if v_conv.conversation_id is null then
    if v_target_contact_id is not null then
      select ct.*
        into v_final_contact
        from public.crm_contacts ct
       where ct.contact_id = v_target_contact_id
       for update;
      v_merged_contact := true;
    else
      v_name_norm := public.worker_identity_normalize_name(v_display_name);
      v_name_folded := public.crm__internal_fold_vietnamese(v_display_name);
      insert into public.crm_contacts (
        full_name, full_name_norm, full_name_folded, created_at, updated_at
      ) values (
        v_display_name, v_name_norm, v_name_folded, v_event_at, v_event_at
      ) returning * into v_final_contact;
    end if;

    select c.*
      into v_final_cycle
      from public.crm_care_cycles c
     where c.contact_id = v_final_contact.contact_id
       and c.queue_state in ('QUEUED', 'ASSIGNED')
     for update;
  else
    v_old_contact_id := v_conv.contact_id;
    if v_target_contact_id is not null and v_target_contact_id <> v_old_contact_id then
      perform 1
        from public.crm_contacts ct
       where ct.contact_id in (v_old_contact_id, v_target_contact_id)
       order by ct.contact_id asc
       for update;

      perform 1
        from public.crm_care_cycles c
       where c.contact_id in (v_old_contact_id, v_target_contact_id)
         and c.queue_state in ('QUEUED', 'ASSIGNED')
       order by c.care_cycle_id asc
       for update;

      select ct.*
        into v_final_contact
        from public.crm_contacts ct
       where ct.contact_id = v_target_contact_id;

      select c.*
        into v_old_cycle
        from public.crm_care_cycles c
       where c.contact_id = v_old_contact_id
         and c.queue_state in ('QUEUED', 'ASSIGNED');

      select c.*
        into v_target_cycle
        from public.crm_care_cycles c
       where c.contact_id = v_target_contact_id
         and c.queue_state in ('QUEUED', 'ASSIGNED');

      if v_target_cycle.care_cycle_id is not null then
        if v_old_cycle.care_cycle_id is not null then
          update public.crm_care_cycles c
             set queue_state = 'CLOSED',
                 stage = 'CLOSED_NO_CONVERT',
                 priority_reclaim_due_at = null,
                 close_reason_code = 'MERGED_INTO_EXISTING_CONTACT',
                 close_note = pg_catalog.left('Merged into contact ' || v_target_contact_id::text, 1000),
                 closed_at = v_event_at,
                 next_action_due_at = null,
                 version = c.version + 1
           where c.care_cycle_id = v_old_cycle.care_cycle_id;

          insert into public.crm_care_cycle_tags (care_cycle_id, tag_id, tagged_by_app_user_id, tagged_at)
          select v_target_cycle.care_cycle_id, cct.tag_id, cct.tagged_by_app_user_id, cct.tagged_at
            from public.crm_care_cycle_tags cct
           where cct.care_cycle_id = v_old_cycle.care_cycle_id
          on conflict (care_cycle_id, tag_id) do nothing;
        end if;

        if v_target_cycle.queue_state = 'ASSIGNED' then
          v_prot_expires := public.crm__internal_cycle_protection_expires_at(v_target_cycle.care_cycle_id);
          if v_old_cycle.care_cycle_id is not null
             and v_old_cycle.queue_state = 'ASSIGNED'
             and v_old_cycle.assigned_app_user_id is not null
             and v_target_cycle.assigned_app_user_id is distinct from v_old_cycle.assigned_app_user_id
             and v_prot_expires <= v_now then
            update public.crm_care_cycles c
               set previous_assigned_app_user_id = c.assigned_app_user_id,
                   assigned_app_user_id = v_old_cycle.assigned_app_user_id,
                   assigned_person_id = v_old_cycle.assigned_person_id,
                   assigned_at = v_event_at,
                   assignment_origin = 'INBOX_ASSIGN',
                   priority_reclaim_due_at = null,
                   stage = case when c.stage = 'NEW' then 'CONTACTING' else c.stage end,
                   acquisition_source_channel = v_source_channel,
                   version = c.version + 1
             where c.care_cycle_id = v_target_cycle.care_cycle_id
             returning * into v_target_cycle;
          elsif (v_old_cycle.care_cycle_id is null or v_old_cycle.queue_state <> 'ASSIGNED')
                and v_prot_expires <= v_now then
            update public.crm_care_cycles c
               set queue_state = 'QUEUED',
                   stage = 'NEW',
                   previous_assigned_app_user_id = c.assigned_app_user_id,
                   assigned_app_user_id = null,
                   assigned_person_id = null,
                   assigned_at = null,
                   assignment_origin = null,
                   priority_reclaim_due_at = null,
                   acquisition_source_channel = v_source_channel,
                   version = c.version + 1
             where c.care_cycle_id = v_target_cycle.care_cycle_id
             returning * into v_target_cycle;
          end if;
        elsif v_target_cycle.queue_state = 'QUEUED'
              and v_old_cycle.care_cycle_id is not null
              and v_old_cycle.queue_state = 'ASSIGNED'
              and v_old_cycle.assigned_app_user_id is not null then
          update public.crm_care_cycles c
             set queue_state = 'ASSIGNED',
                 stage = case when c.stage = 'NEW' then 'CONTACTING' else c.stage end,
                 assigned_app_user_id = v_old_cycle.assigned_app_user_id,
                 assigned_person_id = v_old_cycle.assigned_person_id,
                 assigned_at = v_event_at,
                 assignment_origin = 'INBOX_ASSIGN',
                 priority_reclaim_due_at = null,
                 acquisition_source_channel = v_source_channel,
                 version = c.version + 1
           where c.care_cycle_id = v_target_cycle.care_cycle_id
           returning * into v_target_cycle;
        end if;

        v_final_cycle := v_target_cycle;
      elsif v_old_cycle.care_cycle_id is not null then
        update public.crm_care_cycles c
           set queue_state = 'CLOSED',
               stage = 'CLOSED_NO_CONVERT',
               priority_reclaim_due_at = null,
               close_reason_code = 'MERGED_INTO_EXISTING_CONTACT',
               close_note = pg_catalog.left('Merged into contact ' || v_target_contact_id::text, 1000),
               closed_at = v_event_at,
               next_action_due_at = null,
               version = c.version + 1
         where c.care_cycle_id = v_old_cycle.care_cycle_id;

        insert into public.crm_care_cycles (
          contact_id, queue_state, stage,
          assigned_app_user_id, assigned_person_id, assigned_at,
          first_attempt_at, last_attempt_at, last_meaningful_touch_at,
          last_outcome_code, next_action_due_at,
          acquisition_source_channel, latest_source_channel, latest_source_at,
          target_project_id, target_industrial_park_id, target_brief_id,
          has_new_inbound_touch, reapplied_after_dnc, created_at, updated_at
        ) values (
          v_target_contact_id, v_old_cycle.queue_state, v_old_cycle.stage,
          v_old_cycle.assigned_app_user_id, v_old_cycle.assigned_person_id, v_old_cycle.assigned_at,
          v_old_cycle.first_attempt_at, v_old_cycle.last_attempt_at, v_old_cycle.last_meaningful_touch_at,
          v_old_cycle.last_outcome_code, v_old_cycle.next_action_due_at,
          coalesce(v_old_cycle.acquisition_source_channel, v_source_channel), v_source_channel, greatest(coalesce(v_old_cycle.latest_source_at, v_event_at), v_event_at),
          coalesce(v_old_cycle.target_project_id, v_final_contact.desired_project_id),
          coalesce(v_old_cycle.target_industrial_park_id, v_final_contact.desired_industrial_park_id),
          v_old_cycle.target_brief_id,
          true, v_old_cycle.reapplied_after_dnc or v_final_contact.do_not_contact,
          v_event_at, v_event_at
        ) returning * into v_final_cycle;

        insert into public.crm_care_cycle_tags (care_cycle_id, tag_id, tagged_by_app_user_id, tagged_at)
        select v_final_cycle.care_cycle_id, cct.tag_id, cct.tagged_by_app_user_id, cct.tagged_at
          from public.crm_care_cycle_tags cct
         where cct.care_cycle_id = v_old_cycle.care_cycle_id
        on conflict (care_cycle_id, tag_id) do nothing;
      end if;

      v_merged_contact := true;
    else
      select ct.*
        into v_final_contact
        from public.crm_contacts ct
       where ct.contact_id = v_old_contact_id
       for update;

      select c.*
        into v_final_cycle
        from public.crm_care_cycles c
       where c.contact_id = v_final_contact.contact_id
         and c.queue_state in ('QUEUED', 'ASSIGNED')
       for update;
    end if;
  end if;

  -- Attach extracted phone to final contact only when NOT isolated for human review
  if v_extracted_phone is not null and not v_freetext_phone_isolated then
    insert into public.crm_contact_phones (
      contact_id, phone_normalized, is_primary, is_shared_phone, active
    ) values (
      v_final_contact.contact_id,
      v_extracted_phone,
      not exists (
        select 1 from public.crm_contact_phones p
         where p.contact_id = v_final_contact.contact_id and p.active = true and p.is_primary = true
      ),
      v_phone_is_shared,
      true
    )
    on conflict (contact_id, phone_normalized) do update
      set active = true,
          is_shared_phone = public.crm_contact_phones.is_shared_phone or excluded.is_shared_phone;
  end if;

  select exists (
    select 1 from public.crm_contact_phones cp
     where cp.contact_id = v_final_contact.contact_id
       and cp.active = true
  ) into v_has_phone;

  v_phone_newly_captured := v_has_phone and not coalesce(v_conv.has_phone, false);

  if v_sender_kind = 'INBOUND_CUSTOMER' then
    select p.*
      into v_policy
      from public.crm_policy_settings p
     where p.policy_key = 'DEFAULT';

    v_routing := public.crm__internal_resolve_channel_routing(
      v_account.channel_account_id,
      coalesce(v_final_contact.desired_project_id, v_account.default_project_id)
    );
    v_routing_mode := coalesce(v_routing->>'mode', 'GLOBAL_TELESALE');
    v_source_branch_id := coalesce(nullif(v_routing->>'effective_branch_id', '')::uuid, v_account.branch_id);
    if pg_catalog.jsonb_typeof(v_routing->'candidate_user_ids') = 'array' then
      v_candidate_ids := coalesce(
        array(select (pg_catalog.jsonb_array_elements_text(v_routing->'candidate_user_ids'))::uuid),
        array[]::uuid[]
      );
    else
      v_candidate_ids := null;
    end if;
  end if;

  if v_final_cycle.care_cycle_id is not null then
    if v_sender_kind = 'INBOUND_CUSTOMER' then
      update public.crm_care_cycles c
         set has_new_inbound_touch = true,
             last_meaningful_touch_at = case
               when c.queue_state = 'ASSIGNED'
                 then greatest(coalesce(c.last_meaningful_touch_at, v_event_at), v_event_at)
               else c.last_meaningful_touch_at
             end,
             acquisition_source_channel = public.crm__internal_resolve_cycle_acquisition_channel(
               c.acquisition_source_channel, c.queue_state, c.care_cycle_id, v_source_channel, v_now, null
             ),
             source_channel_account_id = coalesce(c.source_channel_account_id, v_account.channel_account_id),
             source_branch_id = coalesce(c.source_branch_id, v_source_branch_id),
             source_external_account_id = coalesce(c.source_external_account_id, pg_catalog.left(v_account.external_account_id, 128)),
             source_external_account_name = coalesce(c.source_external_account_name, pg_catalog.left(v_account.display_name, 160)),
             latest_source_channel = v_source_channel,
             latest_source_at = greatest(coalesce(c.latest_source_at, v_event_at), v_event_at),
             reapplied_after_dnc = c.reapplied_after_dnc or v_final_contact.do_not_contact,
             version = c.version + 1
       where c.care_cycle_id = v_final_cycle.care_cycle_id
       returning * into v_final_cycle;

      if v_final_cycle.queue_state = 'QUEUED'
         and v_has_phone
         and not coalesce(v_final_cycle.archived_to_stop_care, false)
         and not v_freetext_phone_isolated
         and coalesce(v_policy.auto_assign_ads_lead_to_telesale, false)
         and v_routing_mode not in ('UNCONFIGURED_PAGE', 'BRANCH_QUEUE_ONLY') then
        if v_routing_mode = 'GLOBAL_TELESALE' then
          v_telesale_id := public.crm__internal_pick_weighted_agent(
            v_final_cycle.previous_assigned_app_user_id, null, '{}'::jsonb
          );
        elsif coalesce(pg_catalog.array_length(v_candidate_ids, 1), 0) > 0 then
          v_telesale_id := public.crm__internal_pick_weighted_agent(
            v_final_cycle.previous_assigned_app_user_id, v_candidate_ids, '{}'::jsonb
          );
        else
          -- Strict branch guard: never leak across branches
          v_telesale_id := null;
        end if;
        if v_telesale_id is not null then
          update public.crm_care_cycles c
             set queue_state = 'ASSIGNED',
                 assigned_app_user_id = v_telesale_id,
                 assigned_person_id = public.crm__internal_resolve_active_person_id(v_telesale_id),
                 assigned_at = v_now,
                 assignment_origin = 'WEIGHTED_AUTO_DISPATCH',
                 priority_reclaim_due_at = null,
                 version = c.version + 1
           where c.care_cycle_id = v_final_cycle.care_cycle_id
           returning * into v_final_cycle;

          insert into public.crm_assignment_events (
            care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
            actor_app_user_id, reason, metadata, created_at
          ) values (
            v_final_cycle.care_cycle_id,
            'WEIGHTED_AUTO_ASSIGN',
            null,
            v_telesale_id,
            null,
            case
              when v_routing_mode in ('BRANCH_WEIGHTED_POOL', 'CUSTOM_AGENT_POOL')
                then 'ADS_AUTO_DISPATCH_BRANCH_CHANNEL'
              else 'ADS_AUTO_DISPATCH_TELESALE'
            end,
            pg_catalog.jsonb_strip_nulls(
              pg_catalog.jsonb_build_object(
                'source_channel', v_source_channel,
                'channel_kind', v_channel_kind,
                'channel_account_id', v_account.channel_account_id,
                'source_branch_id', v_source_branch_id,
                'routing_mode', v_routing_mode
              )
            ),
            v_now
          );
        end if;
      end if;
    end if;
  elsif v_sender_kind = 'INBOUND_CUSTOMER' then
    -- Keep phone-less OA/FB conversations strictly in Omnichannel Inbox until a phone is captured
    if v_has_phone then
      if not v_freetext_phone_isolated
         and coalesce(v_policy.auto_assign_ads_lead_to_telesale, false)
         and v_routing_mode not in ('UNCONFIGURED_PAGE', 'BRANCH_QUEUE_ONLY') then
        if v_routing_mode = 'GLOBAL_TELESALE' then
          v_telesale_id := public.crm__internal_pick_weighted_agent(null, null, '{}'::jsonb);
        elsif coalesce(pg_catalog.array_length(v_candidate_ids, 1), 0) > 0 then
          v_telesale_id := public.crm__internal_pick_weighted_agent(null, v_candidate_ids, '{}'::jsonb);
        else
          -- Strict branch guard: never leak across branches
          v_telesale_id := null;
        end if;
      end if;

      insert into public.crm_care_cycles (
        contact_id, queue_state, stage,
        assigned_app_user_id, assigned_person_id, assigned_at,
        assignment_origin, priority_reclaim_due_at,
        acquisition_source_channel, latest_source_channel, latest_source_at,
        source_channel_account_id, source_branch_id,
        source_external_account_id, source_external_account_name,
        target_project_id, target_industrial_park_id,
        has_new_inbound_touch, reapplied_after_dnc,
        created_at, updated_at
      ) values (
        v_final_contact.contact_id,
        case when v_telesale_id is not null then 'ASSIGNED' else 'QUEUED' end,
        'NEW',
        v_telesale_id,
        case when v_telesale_id is not null then public.crm__internal_resolve_active_person_id(v_telesale_id) else null end,
        case when v_telesale_id is not null then v_event_at else null end,
        case when v_telesale_id is not null then 'WEIGHTED_AUTO_DISPATCH' else null end,
        null,
        v_source_channel, v_source_channel, v_event_at,
        v_account.channel_account_id, v_source_branch_id,
        pg_catalog.left(v_account.external_account_id, 128), pg_catalog.left(v_account.display_name, 160),
        coalesce(v_final_contact.desired_project_id, v_account.default_project_id), v_final_contact.desired_industrial_park_id,
        true, v_final_contact.do_not_contact,
        v_event_at, v_event_at
      ) returning * into v_final_cycle;

      if v_telesale_id is not null then
        insert into public.crm_assignment_events (
          care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
          actor_app_user_id, reason, metadata, created_at
        ) values (
          v_final_cycle.care_cycle_id,
          'WEIGHTED_AUTO_ASSIGN',
          null,
          v_telesale_id,
          null,
          case
            when v_routing_mode in ('BRANCH_WEIGHTED_POOL', 'CUSTOM_AGENT_POOL')
              then 'ADS_AUTO_DISPATCH_BRANCH_CHANNEL'
            else 'ADS_AUTO_DISPATCH_TELESALE'
          end,
          pg_catalog.jsonb_strip_nulls(
            pg_catalog.jsonb_build_object(
              'source_channel', v_source_channel,
              'channel_kind', v_channel_kind,
              'channel_account_id', v_account.channel_account_id,
              'source_branch_id', v_source_branch_id,
              'routing_mode', v_routing_mode
            )
          ),
          v_now
        );
      end if;
    end if;
  end if;

  if v_sender_kind = 'INBOUND_CUSTOMER' then
    v_new_turns := coalesce(v_conv.inbound_turn_count, 0) + 1;
    v_body_folded := coalesce(public.crm__internal_fold_vietnamese(v_body_text), '');
    v_keyword_hit := (
      v_body_folded like '%nhan vien%'
      or v_body_folded like '%tu van%'
      or v_body_folded like '%nguoi that%'
      or v_body_folded like '%goi cho%'
    );
    v_trigger_attention := (
      (not v_has_phone and v_new_turns >= 2)
      or v_keyword_hit
      or v_phone_newly_captured
      or v_freetext_phone_isolated
    );
  else
    v_new_turns := coalesce(v_conv.inbound_turn_count, 0);
    v_trigger_attention := v_freetext_phone_isolated;
  end if;

  if v_conv.conversation_id is null then
    insert into public.crm_conversations (
      channel_account_id, external_user_id, contact_id, care_cycle_id,
      external_display_name, external_avatar_url,
      has_phone, inbound_turn_count, needs_human_attention,
      handover_mode,
      window_free_until, window_api_until,
      unread_count,
      last_customer_message_at, waiting_agent_reply_since,
      last_message_preview, last_message_at,
      created_at, updated_at
    ) values (
      v_account.channel_account_id, v_ext_user_id, v_final_contact.contact_id, v_final_cycle.care_cycle_id,
      v_display_name, v_avatar_url,
      v_has_phone, v_new_turns, v_trigger_attention,
      'BOT_ACTIVE',
      case when v_sender_kind = 'INBOUND_CUSTOMER' then v_event_at + v_free_interval else null end,
      case when v_sender_kind = 'INBOUND_CUSTOMER' then v_event_at + interval '7 days' else null end,
      case when v_sender_kind = 'INBOUND_CUSTOMER' then 1 else 0 end,
      case when v_sender_kind = 'INBOUND_CUSTOMER' then v_event_at else null end,
      case when v_sender_kind = 'INBOUND_CUSTOMER' then v_event_at else null end,
      v_preview, v_event_at,
      v_event_at, v_event_at
    ) returning * into v_conv;
  else
    update public.crm_conversations cv
       set contact_id = v_final_contact.contact_id,
           care_cycle_id = coalesce(v_final_cycle.care_cycle_id, cv.care_cycle_id),
           external_display_name = coalesce(v_raw_display_name, cv.external_display_name),
           external_avatar_url = coalesce(v_avatar_url, cv.external_avatar_url),
           has_phone = v_has_phone,
           inbound_turn_count = v_new_turns,
           needs_human_attention = cv.needs_human_attention or v_trigger_attention,
           window_free_until = case
             when v_sender_kind = 'INBOUND_CUSTOMER'
               then greatest(coalesce(cv.window_free_until, v_event_at + v_free_interval), v_event_at + v_free_interval)
             else cv.window_free_until
           end,
           window_api_until = case
             when v_sender_kind = 'INBOUND_CUSTOMER'
               then greatest(coalesce(cv.window_api_until, v_event_at + interval '7 days'), v_event_at + interval '7 days')
             else cv.window_api_until
           end,
           unread_count = case
             when v_sender_kind = 'INBOUND_CUSTOMER' then cv.unread_count + 1
             else cv.unread_count
           end,
           last_customer_message_at = case
             when v_sender_kind = 'INBOUND_CUSTOMER'
               then greatest(coalesce(cv.last_customer_message_at, v_event_at), v_event_at)
             else cv.last_customer_message_at
           end,
           waiting_agent_reply_since = case
             when v_sender_kind = 'INBOUND_CUSTOMER'
               then coalesce(cv.waiting_agent_reply_since, v_event_at)
             else cv.waiting_agent_reply_since
           end,
           last_message_preview = v_preview,
           last_message_at = greatest(cv.last_message_at, v_event_at),
           version = cv.version + 1
     where cv.conversation_id = v_conv.conversation_id
     returning * into v_conv;
  end if;

  if v_final_cycle.care_cycle_id is not null and v_sender_kind = 'INBOUND_CUSTOMER' then
    insert into public.crm_lead_sources (
      contact_id, care_cycle_id, source_channel, idempotency_source_key,
      channel_account_id, source_branch_id, external_account_id, external_account_name,
      external_ref, raw_context, captured_at
    ) values (
      v_final_contact.contact_id,
      v_final_cycle.care_cycle_id,
      v_source_channel,
      'inbox:' || v_channel_kind || ':' || v_conv.conversation_id::text || ':' || v_final_cycle.care_cycle_id::text,
      v_account.channel_account_id,
      v_source_branch_id,
      pg_catalog.left(v_account.external_account_id, 128),
      pg_catalog.left(v_account.display_name, 160),
      pg_catalog.left(v_ext_user_id, 160),
      pg_catalog.jsonb_strip_nulls(
        pg_catalog.jsonb_build_object(
          'channel_account_id', v_account.channel_account_id,
          'source_branch_id', v_source_branch_id,
          'conversation_id', v_conv.conversation_id,
          'tracking_ref', v_tracking_ref
        )
      ),
      v_event_at
    ) on conflict (idempotency_source_key) do nothing;
  end if;

  insert into public.crm_conversation_messages (
    conversation_id, provider_msg_id, sender_kind, sender_display_name,
    content_type, body_text, attachment_meta, extracted_phone_normalized,
    delivery_status, created_at
  ) values (
    v_conv.conversation_id,
    v_provider_msg_id,
    v_sender_kind,
    case when v_sender_kind = 'INBOUND_CUSTOMER' then v_conv.external_display_name else 'Hệ thống' end,
    v_content_type,
    v_body_text,
    case
      when v_tracking_ref is not null then v_attach || pg_catalog.jsonb_build_object('tracking_ref', v_tracking_ref)
      else v_attach
    end,
    v_extracted_phone,
    'DELIVERED',
    v_event_at
  ) returning message_id into v_msg_id;

  v_eff_mode := case
    when v_conv.handover_mode = 'HUMAN_TALKING' and v_conv.human_active_until is not null and v_conv.human_active_until > v_now
      then 'HUMAN_TALKING'
    else 'BOT_ACTIVE'
  end;

  return pg_catalog.jsonb_build_object(
    'deduplicated', false,
    'echo_upgraded', false,
    'conversation_id', v_conv.conversation_id,
    'contact_id', v_conv.contact_id,
    'care_cycle_id', v_conv.care_cycle_id,
    'assigned_app_user_id', case when v_final_cycle.queue_state = 'ASSIGNED' then v_final_cycle.assigned_app_user_id else null end,
    'message_id', v_msg_id,
    'sender_kind', v_sender_kind,
    'has_phone', v_conv.has_phone,
    'phone_captured', v_phone_newly_captured,
    'extracted_phone_normalized', v_extracted_phone,
    'merged_contact', v_merged_contact,
    'needs_human_attention', v_conv.needs_human_attention,
    'handover_mode', v_conv.handover_mode,
    'effective_handover_mode', v_eff_mode
  );
end;
$function$;

revoke all on function public.crm_ingest_webhook_event_v1(
  text, text, text, text, text, text, text, jsonb, text, text, text, text, text, timestamptz
) from public, anon, authenticated, service_role;
grant execute on function public.crm_ingest_webhook_event_v1(
  text, text, text, text, text, text, text, jsonb, text, text, text, text, text, timestamptz
) to service_role;

-- SECTION 2: crm_attach_phone_to_social_contact_v1
create or replace function public.crm_attach_phone_to_social_contact_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_conversation_id uuid,
  p_phone text,
  p_is_shared_phone boolean default false,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_can_manage boolean;
  v_is_branch_scoped boolean := false;
  v_managed_branch_ids uuid[] := array[]::uuid[];
  v_conv_branch_id uuid := null;
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'ATTACH_PHONE_SOCIAL_CONTACT';
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_phone text := public.crm__internal_normalize_phone(p_phone);
  v_is_shared boolean := coalesce(p_is_shared_phone, false);
  v_hash text;
  v_replayed jsonb;
  v_conv_meta record;
  v_conv public.crm_conversations%rowtype;
  v_conv_cycle public.crm_care_cycles%rowtype;
  v_conv_cycle_found boolean := false;
  v_existing_owner_id uuid := null;
  v_phone_already_shared boolean := false;
  v_owner_contact public.crm_contacts%rowtype;
  v_owner_cycle public.crm_care_cycles%rowtype;
  v_owner_cycle_found boolean := false;
  v_final_contact_id uuid;
  v_final_cycle public.crm_care_cycles%rowtype;
  v_merged boolean := false;
  v_reassigned_protected boolean := false;
  v_prot_expires timestamptz;
  v_channel_kind text;
  v_source_channel text;
  v_target_owner_user_id uuid;
  v_target_owner_person_id uuid;
  v_max_open_assigned integer := null;
  v_open_assigned_count integer := 0;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);
  v_is_branch_scoped := coalesce((v_access->>'is_branch_scoped_manager')::boolean, false);
  v_managed_branch_ids := coalesce(
    array(
      select (pg_catalog.jsonb_array_elements_text(coalesce(v_access->'managed_branch_ids', '[]'::jsonb)))::uuid
    ),
    array[]::uuid[]
  );

  if p_conversation_id is null or v_phone is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'conversation_id', p_conversation_id,
      'phone', v_phone,
      'is_shared_phone', v_is_shared
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  -- Pre-read external key so canonical advisory lock order (conv_ext -> phone) matches webhook ingest
  select cv.channel_account_id, cv.external_user_id, ca.channel_kind, ca.branch_id, ca.external_account_id, ca.display_name
    into v_conv_meta
    from public.crm_conversations cv
    join public.crm_channel_accounts ca on ca.channel_account_id = cv.channel_account_id
   where cv.conversation_id = p_conversation_id;

  if not found then
    raise exception 'CONVERSATION_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_channel_kind := v_conv_meta.channel_kind;
  v_source_channel := case when v_channel_kind = 'ZALO_OA' then 'ZALO_OA' else 'FACEBOOK' end;

  perform pg_catalog.pg_advisory_xact_lock(
    public.crm__internal_lock_key('conv_ext:' || v_conv_meta.channel_account_id::text || ':' || v_conv_meta.external_user_id)
  );
  perform pg_catalog.pg_advisory_xact_lock(
    public.crm__internal_lock_key('phone:' || v_phone)
  );

  select cv.*
    into v_conv
    from public.crm_conversations cv
   where cv.conversation_id = p_conversation_id
   for update;

  select c.* into v_conv_cycle
    from public.crm_care_cycles c
   where c.contact_id = v_conv.contact_id
     and (
       c.queue_state in ('ASSIGNED', 'QUEUED')
       or c.care_cycle_id = v_conv.care_cycle_id
     )
   order by (c.queue_state in ('ASSIGNED', 'QUEUED')) desc,
            (c.care_cycle_id = v_conv.care_cycle_id) desc,
            c.created_at desc
   limit 1;
  v_conv_cycle_found := found;

  v_conv_branch_id := v_conv_meta.branch_id;
  if v_is_branch_scoped
     and not (
       v_conv_cycle_found
       and v_conv_cycle.queue_state = 'ASSIGNED'
       and v_conv_cycle.assigned_app_user_id = p_app_user_id
     ) then
    if coalesce(case when v_conv_cycle_found then v_conv_cycle.source_branch_id else null end, v_conv_branch_id) is null
       or not (coalesce(case when v_conv_cycle_found then v_conv_cycle.source_branch_id else null end, v_conv_branch_id) = any(v_managed_branch_ids)) then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  if not v_can_manage then
    if not v_conv_cycle_found
       or v_conv_cycle.queue_state <> 'ASSIGNED'
       or coalesce(v_conv_cycle.archived_to_stop_care, false)
       or v_conv_cycle.assigned_app_user_id is distinct from p_app_user_id then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  select exists (
    select 1 from public.crm_contact_phones cp
     where cp.phone_normalized = v_phone
       and cp.active = true
       and cp.is_shared_phone = true
  ) into v_phone_already_shared;

  -- Only CRM managers may convert an unshared phone across unrelated contacts into a shared phone
  if v_is_shared and not v_can_manage and not v_phone_already_shared then
    if exists (
      select 1
        from public.crm_contact_phones cp
       where cp.phone_normalized = v_phone
         and cp.active = true
         and cp.contact_id <> v_conv.contact_id
    ) then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  if v_phone_already_shared then
    v_is_shared := true;
  end if;

  if not v_is_shared then
    select cp.contact_id
      into v_existing_owner_id
      from public.crm_contact_phones cp
     where cp.phone_normalized = v_phone
       and cp.active = true
       and cp.is_shared_phone = false
       and cp.contact_id <> v_conv.contact_id
     limit 1;
  end if;

  if v_existing_owner_id is not null and not v_is_shared then
    -- Lock both contacts ascending, then open cycles ascending
    perform 1
      from public.crm_contacts ct
     where ct.contact_id in (v_conv.contact_id, v_existing_owner_id)
     order by ct.contact_id asc
     for update;

    perform 1
      from public.crm_care_cycles c
     where c.contact_id in (v_conv.contact_id, v_existing_owner_id)
       and c.queue_state in ('QUEUED', 'ASSIGNED')
     order by c.care_cycle_id asc
     for update;

    select ct.* into v_owner_contact
      from public.crm_contacts ct
     where ct.contact_id = v_existing_owner_id;

    -- Block non-managers from reopening do_not_contact or Stop-Care archived contacts
    if not v_can_manage and (
      coalesce(v_owner_contact.do_not_contact, false)
      or exists (
        select 1
          from public.crm_care_cycles sc
         where sc.contact_id = v_existing_owner_id
           and coalesce(sc.archived_to_stop_care, false)
      )
    ) then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;

    select c.* into v_conv_cycle
      from public.crm_care_cycles c
     where c.contact_id = v_conv.contact_id
       and c.queue_state in ('QUEUED', 'ASSIGNED');
    v_conv_cycle_found := found;

    select c.* into v_owner_cycle
      from public.crm_care_cycles c
     where c.contact_id = v_existing_owner_id
       and c.queue_state in ('QUEUED', 'ASSIGNED');
    v_owner_cycle_found := found;

    v_merged := true;
    v_final_contact_id := v_existing_owner_id;

    if v_owner_cycle_found then
      if v_conv_cycle_found then
        update public.crm_care_cycles c
           set queue_state = 'CLOSED',
               stage = 'CLOSED_NO_CONVERT',
               priority_reclaim_due_at = null,
               close_reason_code = 'MERGED_INTO_EXISTING_CONTACT',
               close_note = pg_catalog.left('Merged into contact ' || v_existing_owner_id::text, 1000),
               closed_at = v_now,
               next_action_due_at = null,
               version = c.version + 1
         where c.care_cycle_id = v_conv_cycle.care_cycle_id;

        insert into public.crm_care_cycle_tags (care_cycle_id, tag_id, tagged_by_app_user_id, tagged_at)
        select v_owner_cycle.care_cycle_id, cct.tag_id, cct.tagged_by_app_user_id, cct.tagged_at
          from public.crm_care_cycle_tags cct
         where cct.care_cycle_id = v_conv_cycle.care_cycle_id
        on conflict (care_cycle_id, tag_id) do nothing;
      end if;

      if v_owner_cycle.queue_state = 'ASSIGNED' then
        v_target_owner_user_id := coalesce(
          case when v_conv_cycle_found then v_conv_cycle.assigned_app_user_id else null end,
          p_app_user_id
        );
        v_prot_expires := public.crm__internal_cycle_protection_expires_at(v_owner_cycle.care_cycle_id);
        if v_owner_cycle.assigned_app_user_id <> v_target_owner_user_id and v_prot_expires > v_now then
          v_reassigned_protected := true;
          update public.crm_care_cycles c
             set has_new_inbound_touch = true,
                 acquisition_source_channel = public.crm__internal_resolve_cycle_acquisition_channel(
                   c.acquisition_source_channel, c.queue_state, c.care_cycle_id, v_source_channel, v_now, v_prot_expires
                 ),
                 latest_source_channel = v_source_channel,
                 latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
                 version = c.version + 1
           where c.care_cycle_id = v_owner_cycle.care_cycle_id
           returning * into v_final_cycle;
        elsif v_owner_cycle.assigned_app_user_id <> v_target_owner_user_id and v_prot_expires <= v_now then
          if not v_can_manage then
            select w.max_open_assigned
              into v_max_open_assigned
              from public.crm_agent_dispatch_weights w
             where w.app_user_id = v_target_owner_user_id;
            if v_max_open_assigned is not null then
              select pg_catalog.count(*)::integer
                into v_open_assigned_count
                from public.crm_care_cycles c
               where c.queue_state = 'ASSIGNED'
                 and not coalesce(c.archived_to_stop_care, false)
                 and c.assigned_app_user_id = v_target_owner_user_id
                 and c.care_cycle_id <> v_owner_cycle.care_cycle_id;
              if v_open_assigned_count >= v_max_open_assigned then
                raise exception 'CRM_AGENT_CAPACITY_REACHED' using errcode = 'PT409';
              end if;
            end if;
          end if;

          v_target_owner_person_id := public.crm__internal_resolve_active_person_id(v_target_owner_user_id);
          update public.crm_care_cycles c
             set previous_assigned_app_user_id = c.assigned_app_user_id,
                 assigned_app_user_id = v_target_owner_user_id,
                 assigned_person_id = v_target_owner_person_id,
                 assigned_at = v_now,
                 assignment_origin = 'INBOX_ASSIGN',
                 priority_reclaim_due_at = null,
                 stage = case when c.stage = 'NEW' then 'CONTACTING' else c.stage end,
                 acquisition_source_channel = v_source_channel,
                 latest_source_channel = v_source_channel,
                 latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
                 version = c.version + 1
           where c.care_cycle_id = v_owner_cycle.care_cycle_id
           returning * into v_final_cycle;
        else
          update public.crm_care_cycles c
             set acquisition_source_channel = public.crm__internal_resolve_cycle_acquisition_channel(
                   c.acquisition_source_channel, c.queue_state, c.care_cycle_id, v_source_channel, v_now, v_prot_expires
                 ),
                 latest_source_channel = v_source_channel,
                 latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
                 version = c.version + 1
           where c.care_cycle_id = v_owner_cycle.care_cycle_id
           returning * into v_final_cycle;
        end if;
      else
        v_target_owner_user_id := case
          when v_conv_cycle_found and v_conv_cycle.assigned_app_user_id is not null then v_conv_cycle.assigned_app_user_id
          when not v_can_manage then p_app_user_id
          else null
        end;
        if v_target_owner_user_id is not null then
          if not v_can_manage then
            select w.max_open_assigned
              into v_max_open_assigned
              from public.crm_agent_dispatch_weights w
             where w.app_user_id = v_target_owner_user_id;
            if v_max_open_assigned is not null then
              select pg_catalog.count(*)::integer
                into v_open_assigned_count
                from public.crm_care_cycles c
               where c.queue_state = 'ASSIGNED'
                 and not coalesce(c.archived_to_stop_care, false)
                 and c.assigned_app_user_id = v_target_owner_user_id
                 and c.care_cycle_id <> v_owner_cycle.care_cycle_id;
              if v_open_assigned_count >= v_max_open_assigned then
                raise exception 'CRM_AGENT_CAPACITY_REACHED' using errcode = 'PT409';
              end if;
            end if;
          end if;

          v_target_owner_person_id := public.crm__internal_resolve_active_person_id(v_target_owner_user_id);
          update public.crm_care_cycles c
             set queue_state = 'ASSIGNED',
                 stage = case when c.stage = 'NEW' then 'CONTACTING' else c.stage end,
                 assigned_app_user_id = v_target_owner_user_id,
                 assigned_person_id = v_target_owner_person_id,
                 assigned_at = v_now,
                 assignment_origin = 'INBOX_ASSIGN',
                 priority_reclaim_due_at = null,
                 acquisition_source_channel = v_source_channel,
                 latest_source_channel = v_source_channel,
                 latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
                 version = c.version + 1
           where c.care_cycle_id = v_owner_cycle.care_cycle_id
           returning * into v_final_cycle;
        else
          update public.crm_care_cycles c
             set acquisition_source_channel = v_source_channel,
                 source_channel_account_id = coalesce(c.source_channel_account_id, v_conv_meta.channel_account_id),
                 source_branch_id = coalesce(c.source_branch_id, v_conv_meta.branch_id),
                 source_external_account_id = coalesce(c.source_external_account_id, pg_catalog.left(v_conv_meta.external_account_id, 128)),
                 source_external_account_name = coalesce(c.source_external_account_name, pg_catalog.left(v_conv_meta.display_name, 160)),
                 latest_source_channel = v_source_channel,
                 latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
                 version = c.version + 1
           where c.care_cycle_id = v_owner_cycle.care_cycle_id
           returning * into v_final_cycle;
        end if;
      end if;
    elsif v_conv_cycle_found then
      update public.crm_care_cycles c
         set queue_state = 'CLOSED',
             stage = 'CLOSED_NO_CONVERT',
             priority_reclaim_due_at = null,
             close_reason_code = 'MERGED_INTO_EXISTING_CONTACT',
             close_note = pg_catalog.left('Merged into contact ' || v_existing_owner_id::text, 1000),
             closed_at = v_now,
             next_action_due_at = null,
             version = c.version + 1
       where c.care_cycle_id = v_conv_cycle.care_cycle_id;

      if not v_can_manage and v_conv_cycle.queue_state = 'ASSIGNED' and v_conv_cycle.assigned_app_user_id is not null then
        select w.max_open_assigned
          into v_max_open_assigned
          from public.crm_agent_dispatch_weights w
         where w.app_user_id = v_conv_cycle.assigned_app_user_id;
        if v_max_open_assigned is not null then
          select pg_catalog.count(*)::integer
            into v_open_assigned_count
            from public.crm_care_cycles c
           where c.queue_state = 'ASSIGNED'
             and not coalesce(c.archived_to_stop_care, false)
             and c.assigned_app_user_id = v_conv_cycle.assigned_app_user_id;
          if v_open_assigned_count >= v_max_open_assigned then
            raise exception 'CRM_AGENT_CAPACITY_REACHED' using errcode = 'PT409';
          end if;
        end if;
      end if;

      insert into public.crm_care_cycles (
        contact_id, queue_state, stage,
        assigned_app_user_id, assigned_person_id, assigned_at,
        first_attempt_at, last_attempt_at, last_meaningful_touch_at,
        last_outcome_code, next_action_due_at,
        acquisition_source_channel, latest_source_channel, latest_source_at,
        source_channel_account_id, source_branch_id,
        source_external_account_id, source_external_account_name,
        target_project_id, target_industrial_park_id, target_brief_id,
        has_new_inbound_touch, reapplied_after_dnc, created_at, updated_at
      ) values (
        v_existing_owner_id, v_conv_cycle.queue_state, v_conv_cycle.stage,
        v_conv_cycle.assigned_app_user_id, v_conv_cycle.assigned_person_id, v_conv_cycle.assigned_at,
        v_conv_cycle.first_attempt_at, v_conv_cycle.last_attempt_at, v_conv_cycle.last_meaningful_touch_at,
        v_conv_cycle.last_outcome_code, v_conv_cycle.next_action_due_at,
        coalesce(v_conv_cycle.acquisition_source_channel, v_source_channel), v_source_channel, v_now,
        coalesce(v_conv_cycle.source_channel_account_id, v_conv_meta.channel_account_id),
        coalesce(v_conv_cycle.source_branch_id, v_conv_meta.branch_id),
        coalesce(v_conv_cycle.source_external_account_id, pg_catalog.left(v_conv_meta.external_account_id, 128)),
        coalesce(v_conv_cycle.source_external_account_name, pg_catalog.left(v_conv_meta.display_name, 160)),
        coalesce(v_conv_cycle.target_project_id, v_owner_contact.desired_project_id),
        coalesce(v_conv_cycle.target_industrial_park_id, v_owner_contact.desired_industrial_park_id),
        v_conv_cycle.target_brief_id,
        v_conv_cycle.has_new_inbound_touch, v_conv_cycle.reapplied_after_dnc or v_owner_contact.do_not_contact,
        v_now, v_now
      ) returning * into v_final_cycle;

      insert into public.crm_care_cycle_tags (care_cycle_id, tag_id, tagged_by_app_user_id, tagged_at)
      select v_final_cycle.care_cycle_id, cct.tag_id, cct.tagged_by_app_user_id, cct.tagged_at
        from public.crm_care_cycle_tags cct
       where cct.care_cycle_id = v_conv_cycle.care_cycle_id
      on conflict (care_cycle_id, tag_id) do nothing;
    else
      insert into public.crm_care_cycles (
        contact_id, queue_state, stage,
        acquisition_source_channel, latest_source_channel, latest_source_at,
        source_channel_account_id, source_branch_id,
        source_external_account_id, source_external_account_name,
        target_project_id, target_industrial_park_id,
        reapplied_after_dnc, created_at, updated_at
      ) values (
        v_existing_owner_id, 'QUEUED', 'NEW',
        v_source_channel, v_source_channel, v_now,
        v_conv_meta.channel_account_id, v_conv_meta.branch_id,
        pg_catalog.left(v_conv_meta.external_account_id, 128), pg_catalog.left(v_conv_meta.display_name, 160),
        v_owner_contact.desired_project_id, v_owner_contact.desired_industrial_park_id,
        v_owner_contact.do_not_contact, v_now, v_now
      ) returning * into v_final_cycle;
    end if;

    update public.crm_conversations cv
       set contact_id = v_final_contact_id,
           care_cycle_id = v_final_cycle.care_cycle_id,
           has_phone = true,
           version = cv.version + 1
     where cv.conversation_id = v_conv.conversation_id
     returning * into v_conv;
  else
    -- Attach phone directly to conversation's current contact
    select ct.* into v_owner_contact
      from public.crm_contacts ct
     where ct.contact_id = v_conv.contact_id
     for update;

    if not v_can_manage and (
      coalesce(v_owner_contact.do_not_contact, false)
      or exists (
        select 1
          from public.crm_care_cycles sc
         where sc.contact_id = v_conv.contact_id
           and coalesce(sc.archived_to_stop_care, false)
      )
    ) then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;

    select c.* into v_final_cycle
      from public.crm_care_cycles c
     where c.contact_id = v_conv.contact_id
       and c.queue_state in ('QUEUED', 'ASSIGNED')
     for update;

    if v_is_shared and v_can_manage then
      update public.crm_contact_phones
         set is_shared_phone = true
       where phone_normalized = v_phone
         and active = true
         and is_shared_phone = false;
    end if;

    insert into public.crm_contact_phones (
      contact_id, phone_normalized, is_primary, is_shared_phone, active
    ) values (
      v_conv.contact_id,
      v_phone,
      not exists (
        select 1 from public.crm_contact_phones p
         where p.contact_id = v_conv.contact_id and p.active = true and p.is_primary = true
      ),
      v_is_shared,
      true
    )
    on conflict (contact_id, phone_normalized) do update
      set active = true,
          is_shared_phone = public.crm_contact_phones.is_shared_phone or excluded.is_shared_phone;

    v_final_contact_id := v_conv.contact_id;

    if v_final_cycle.care_cycle_id is null then
      insert into public.crm_care_cycles (
        contact_id, queue_state, stage,
        acquisition_source_channel, latest_source_channel, latest_source_at,
        source_channel_account_id, source_branch_id,
        source_external_account_id, source_external_account_name,
        target_project_id, target_industrial_park_id,
        reapplied_after_dnc, created_at, updated_at
      ) values (
        v_conv.contact_id, 'QUEUED', 'NEW',
        v_source_channel, v_source_channel, v_now,
        v_conv_meta.channel_account_id, v_conv_meta.branch_id,
        pg_catalog.left(v_conv_meta.external_account_id, 128), pg_catalog.left(v_conv_meta.display_name, 160),
        v_owner_contact.desired_project_id, v_owner_contact.desired_industrial_park_id,
        v_owner_contact.do_not_contact, v_now, v_now
      ) returning * into v_final_cycle;
    else
      update public.crm_care_cycles c
         set acquisition_source_channel = public.crm__internal_resolve_cycle_acquisition_channel(
               c.acquisition_source_channel, c.queue_state, c.care_cycle_id, v_source_channel, v_now, null
             ),
             source_channel_account_id = coalesce(c.source_channel_account_id, v_conv_meta.channel_account_id),
             source_branch_id = coalesce(c.source_branch_id, v_conv_meta.branch_id),
             source_external_account_id = coalesce(c.source_external_account_id, pg_catalog.left(v_conv_meta.external_account_id, 128)),
             source_external_account_name = coalesce(c.source_external_account_name, pg_catalog.left(v_conv_meta.display_name, 160)),
             latest_source_channel = v_source_channel,
             latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
             version = c.version + 1
       where c.care_cycle_id = v_final_cycle.care_cycle_id
       returning * into v_final_cycle;
    end if;

    update public.crm_conversations cv
       set care_cycle_id = v_final_cycle.care_cycle_id,
           has_phone = true,
           version = cv.version + 1
     where cv.conversation_id = v_conv.conversation_id
     returning * into v_conv;
  end if;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'conversation_id', v_conv.conversation_id,
      'contact_id', v_final_contact_id,
      'care_cycle_id', v_final_cycle.care_cycle_id,
      'phone_normalized', v_phone,
      'is_shared_phone', v_is_shared,
      'has_phone', true,
      'merged_contact', v_merged,
      'reassigned_to_protected_owner', v_reassigned_protected,
      'assigned_app_user_id', v_final_cycle.assigned_app_user_id,
      'queue_state', v_final_cycle.queue_state,
      'stage', v_final_cycle.stage
    )
  );
end;
$function$;

revoke all on function public.crm_attach_phone_to_social_contact_v1(
  uuid, uuid, uuid, text, boolean, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_attach_phone_to_social_contact_v1(
  uuid, uuid, uuid, text, boolean, text
) to service_role;


-- SECTION 16: crm_get_analytics_summary_v1
create or replace function public.crm_get_analytics_summary_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_date_from date default null,

-- SECTION 3: crm__internal_trg_employment_status_offboarding
create or replace function public.crm__internal_trg_employment_status_offboarding()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_auth_date date := public.direct_entry_authorization_date();
  v_eval_date date;
  v_rec record;
  v_policy public.crm_policy_settings%rowtype;
  v_phone text;
  v_name text;
  v_name_norm text;
  v_name_folded text;
  v_leave_reason_trimmed text;
  v_leave_reason_folded text;
  v_last_off_date date;
  v_is_excluded boolean := false;
  v_has_other_active boolean := false;
  v_has_dnc boolean := false;
  v_has_open boolean := false;
  v_has_recent_closed boolean := false;
  v_origin_kind text;
  v_partner_name text;
  v_lock_pm_id uuid;
  v_priority_user_id uuid;
  v_weighted_user_id uuid;
  v_ingested jsonb;
  v_cycle_id uuid;
  v_cycle public.crm_care_cycles%rowtype;
  v_contact public.crm_contacts%rowtype;
  v_phone_is_shared boolean := false;
  v_dnc_reason text;
  v_idem_key text;
  v_raw_context jsonb;
  v_source_branch_id uuid := null;
  v_branch_telesale_ids uuid[] := array[]::uuid[];
begin
  if new.status = 'ON' then
    perform public.crm__internal_close_open_cycles_for_returned_worker(
      new.entry_id, 'REOPENED_ON_EVENT', false
    );
    return null;
  end if;

  if new.status is distinct from 'OFF' then
    return null;
  end if;

  select
    e.entry_id,
    e.employee_code,
    e.project_id,
    prj.display_name as project_name,
    prj.branch_id as project_branch_id,
    e.recruiter_id,
    e.provider_type,
    e.collaborator_id,
    col.display_name as collaborator_name,
    case when e.provider_type = 'vendor' then coalesce(e.vendor_id, vnd_rpm.vendor_id) else null end as vendor_id,
    case when e.provider_type = 'vendor' then coalesce(vnd_entry.display_name, vnd_rpm.vendor_name) else null end as vendor_name,
    e.intake_confirmation_status,
    e.transfer_activation_pending,
    e.voided_at,
    e.deleted_at,
    s.state as submission_state,
    public.crm__internal_resolve_root_worker_id(e.worker_id) as root_worker_id,
    coalesce(wp.display_name, e.worker_details->>'display_name') as display_name,
    coalesce(
      public.crm__internal_normalize_phone(wp.phone),
      case
        when e.worker_details->'phone'->>'state' = 'provided'
          then public.crm__internal_normalize_phone(e.worker_details->'phone'->>'value')
        else null
      end
    ) as phone_normalized,
    case
      when e.worker_details->'national_id'->>'state' = 'provided'
           and public.direct_entry_is_canonical_national_id(
             public.direct_entry_canonical_national_id(e.worker_details->'national_id'->>'value')
           )
        then public.direct_entry_canonical_national_id(e.worker_details->'national_id'->>'value')
      else null
    end as national_id_norm
  into v_rec
  from public.direct_entries e
  join public.direct_entry_submissions s
    on s.submission_id = e.submission_id
  left join public.worker_profiles wp
    on wp.worker_id = public.crm__internal_resolve_root_worker_id(e.worker_id)
  left join public.direct_entry_projects prj
    on prj.project_id = e.project_id
  left join public.collaborators col
    on col.collaborator_id = e.collaborator_id
  left join public.vendors vnd_entry
    on e.provider_type = 'vendor'
   and vnd_entry.vendor_id = e.vendor_id
  left join lateral (
    select rpm.vendor_id, vnd.display_name as vendor_name
      from public.recruiter_provider_memberships rpm
      left join public.vendors vnd
        on vnd.vendor_id = rpm.vendor_id
     where e.provider_type = 'vendor'
       and rpm.recruiter_id = e.recruiter_id
       and rpm.provider_type = 'vendor'
       and rpm.is_current = true
     order by rpm.valid_from desc
     limit 1
  ) vnd_rpm on e.provider_type = 'vendor'
  where e.entry_id = new.entry_id;

  if not found
     or v_rec.submission_state <> 'SUBMITTED'
     or v_rec.voided_at is not null
     or v_rec.deleted_at is not null then
    return null;
  end if;

  v_phone := v_rec.phone_normalized;
  v_name := coalesce(
    nullif(
      pg_catalog.left(
        pg_catalog.btrim(
          pg_catalog.regexp_replace(
            pg_catalog.regexp_replace(coalesce(v_rec.display_name, ''), '[\x00-\x1F\x7F]+', ' ', 'g'),
            '\s+', ' ', 'g'
          )
        ),
        160
      ),
      ''
    ),
    v_rec.employee_code
  );
  v_name_norm := coalesce(
    nullif(pg_catalog.left(pg_catalog.btrim(public.worker_identity_normalize_name(v_name)), 200), ''),
    v_name
  );
  v_name_folded := coalesce(
    nullif(pg_catalog.left(pg_catalog.btrim(public.crm__internal_fold_vietnamese(v_name)), 200), ''),
    pg_catalog.lower(v_name)
  );

  select p.*
    into v_policy
    from public.crm_policy_settings p
   where p.policy_key = 'DEFAULT';

  if not found then
    return null;
  end if;

  v_idem_key := 'offboarding_event:' || new.event_id::text;
  if exists (
    select 1 from public.crm_lead_sources ls where ls.idempotency_source_key = v_idem_key
  ) then
    return null;
  end if;

  v_last_off_date := coalesce(new.leave_date, new.effective_date);
  v_leave_reason_trimmed := pg_catalog.left(nullif(pg_catalog.btrim(new.leave_reason_text), ''), 500);
  v_leave_reason_folded := public.crm__internal_fold_vietnamese(coalesce(new.leave_reason_text, ''));
  v_is_excluded := exists (
    select 1
      from unnest(coalesce(v_policy.excluded_leave_reason_keywords, array[]::text[])) as kw
     where nullif(public.crm__internal_fold_vietnamese(kw), '') is not null
       and pg_catalog.strpos(v_leave_reason_folded, public.crm__internal_fold_vietnamese(kw)) > 0
  );

  v_eval_date := greatest(v_auth_date, coalesce(new.effective_date, v_auth_date));

  -- Check if worker has another active ON or PENDING entry (read-only)
  with peer_entries as (
    select e2.entry_id, e2.intake_confirmation_status, e2.transfer_activation_pending
      from public.direct_entries e2
      join public.direct_entry_submissions s2
        on s2.submission_id = e2.submission_id
       and s2.state = 'SUBMITTED'
     where e2.voided_at is null
       and e2.deleted_at is null
       and e2.loan_rejected_at is null
       and (
         e2.entry_id = v_rec.entry_id
         or (v_rec.root_worker_id is not null and public.crm__internal_resolve_root_worker_id(e2.worker_id) = v_rec.root_worker_id)
         or (
           v_rec.national_id_norm is not null
           and e2.worker_details->'national_id'->>'state' = 'provided'
           and public.direct_entry_canonical_national_id(e2.worker_details->'national_id'->>'value') = v_rec.national_id_norm
         )
       )
  )
  select (
    exists (
      select 1 from peer_entries pe
       where pe.intake_confirmation_status = 'PENDING'
          or pe.transfer_activation_pending = true
    )
    or exists (
      select 1
        from peer_entries pe
        cross join lateral (
          select ev.status
            from public.direct_entry_employment_status_events ev
           where ev.entry_id = pe.entry_id
             and ev.effective_date <= v_eval_date
             and not exists (
               select 1 from public.direct_entry_employment_status_events r
                where r.supersedes_event_id = ev.event_id
             )
           order by ev.effective_date desc, ev.version desc, ev.event_id desc
           limit 1
        ) st
       where st.status = 'ON'
    )
  ) into v_has_other_active;

  if v_has_other_active then
    return null;
  end if;

  with matched_contacts as (
    select distinct ct.contact_id, ct.do_not_contact
      from public.crm_contacts ct
      left join public.crm_contact_phones cp
        on cp.contact_id = ct.contact_id
       and cp.active = true
     where (v_rec.root_worker_id is not null and ct.worker_id = v_rec.root_worker_id)
        or (v_phone is not null and cp.phone_normalized = v_phone and cp.is_shared_phone = false)
        or (v_phone is not null and cp.phone_normalized = v_phone and cp.is_shared_phone = true and ct.full_name_folded = v_name_folded)
  )
  select
    coalesce(pg_catalog.bool_or(mc.do_not_contact), false),
    exists (
      select 1
        from public.crm_care_cycles c
        join matched_contacts mc2 on mc2.contact_id = c.contact_id
       where c.queue_state in ('QUEUED', 'ASSIGNED')
    ),
    (
      v_policy.recare_cooldown_after_closed_cycle_days > 0
      and exists (
        select 1
          from public.crm_care_cycles c
          join matched_contacts mc2 on mc2.contact_id = c.contact_id
         where c.queue_state = 'CLOSED'
           and c.closed_at is not null
           and c.close_reason_code is distinct from 'WORKER_RETURNED_TO_WORK'
           and c.closed_at > v_now - pg_catalog.make_interval(days => v_policy.recare_cooldown_after_closed_cycle_days)
      )
    )
    into v_has_dnc, v_has_open, v_has_recent_closed
    from matched_contacts mc;

  v_origin_kind := case
    when v_rec.provider_type = 'vendor' then 'VENDOR'
    when v_rec.provider_type = 'hrp' and v_rec.collaborator_id is not null then 'HRP_CTV'
    else 'HRP_DIRECT'
  end;

  v_partner_name := case
    when v_origin_kind = 'VENDOR' then pg_catalog.left(nullif(pg_catalog.btrim(v_rec.vendor_name), ''), 256)
    when v_origin_kind = 'HRP_CTV' then pg_catalog.left(nullif(pg_catalog.btrim(v_rec.collaborator_name), ''), 256)
    else null
  end;

  v_raw_context := pg_catalog.jsonb_build_object(
    'trigger_source', 'OFFBOARDING_EVENT_TRIGGER',
    'event_id', new.event_id,
    'entry_id', v_rec.entry_id,
    'old_project_id', v_rec.project_id,
    'previous_project_id', v_rec.project_id,
    'old_project_name', v_rec.project_name,
    'recruiter_id', v_rec.recruiter_id,
    'provider_type', v_rec.provider_type,
    'offboarding_origin_kind', v_origin_kind,
    'leave_date', v_last_off_date,
    'leave_reason_text', new.leave_reason_text,
    'auto_stop_care_excluded', v_is_excluded
  );
  if v_rec.collaborator_id is not null then
    v_raw_context := v_raw_context || pg_catalog.jsonb_build_object(
      'collaborator_id', v_rec.collaborator_id,
      'collaborator_name', v_rec.collaborator_name
    );
  end if;
  if v_origin_kind = 'VENDOR' then
    v_raw_context := v_raw_context || pg_catalog.jsonb_build_object(
      'vendor_id', v_rec.vendor_id,
      'vendor_name', v_rec.vendor_name
    );
  end if;

  -- Excluded leave-reason keywords -> route directly into Kho Ngung cham soc (if contact has no open cycle)
  if v_is_excluded then
    if v_has_open then
      return null;
    end if;

    v_dnc_reason := pg_catalog.left(
      'Tự động loại trừ theo lý do nghỉ: ' || coalesce(new.leave_reason_text, ''),
      500
    );

    if v_phone is not null then
      perform pg_catalog.pg_advisory_xact_lock(public.crm__internal_lock_key('phone:' || v_phone));
    end if;
    if v_rec.root_worker_id is not null then
      perform pg_catalog.pg_advisory_xact_lock(public.crm__internal_lock_key('worker:' || v_rec.root_worker_id::text));
    end if;
    perform pg_catalog.pg_advisory_xact_lock(public.crm__internal_lock_key('source:' || v_idem_key));

    if exists (select 1 from public.crm_lead_sources ls where ls.idempotency_source_key = v_idem_key) then
      return null;
    end if;

    if v_rec.root_worker_id is not null then
      select ct.*
        into v_contact
        from public.crm_contacts ct
       where ct.worker_id = v_rec.root_worker_id
       for update;
    end if;

    if v_contact.contact_id is null and v_phone is not null then
      select ct.*
        into v_contact
        from public.crm_contact_phones cp
        join public.crm_contacts ct on ct.contact_id = cp.contact_id
       where cp.phone_normalized = v_phone
         and cp.active = true
         and cp.is_shared_phone = false
       limit 1
       for update of ct;

      if v_contact.contact_id is null then
        select ct.*
          into v_contact
          from public.crm_contact_phones cp
          join public.crm_contacts ct on ct.contact_id = cp.contact_id
         where cp.phone_normalized = v_phone
           and cp.active = true
           and cp.is_shared_phone = true
           and ct.full_name_folded = v_name_folded
         order by ct.created_at asc
         limit 1
         for update of ct;
      end if;
    end if;

    if v_contact.contact_id is not null then
      if exists (
        select 1
          from public.crm_care_cycles c
         where c.contact_id = v_contact.contact_id
           and c.queue_state in ('QUEUED', 'ASSIGNED')
      ) then
        return null;
      end if;

      update public.crm_contacts ct
         set do_not_contact = true,
             dnc_reason = v_dnc_reason,
             dnc_marked_at = coalesce(ct.dnc_marked_at, v_now),
             worker_id = case
               when ct.worker_id is null
                    and v_rec.root_worker_id is not null
                    and not exists (select 1 from public.crm_contacts o where o.worker_id = v_rec.root_worker_id)
                 then v_rec.root_worker_id
               else ct.worker_id
             end,
             version = ct.version + 1
       where ct.contact_id = v_contact.contact_id
       returning * into v_contact;
    else
      insert into public.crm_contacts (
        full_name, full_name_norm, full_name_folded,
        do_not_contact, dnc_reason, dnc_marked_at,
        worker_id, created_at, updated_at
      ) values (
        v_name, v_name_norm, v_name_folded,
        true, v_dnc_reason, v_now,
        v_rec.root_worker_id, v_now, v_now
      ) returning * into v_contact;
    end if;

    if v_phone is not null then
      select exists (
        select 1
          from public.crm_contact_phones cp
         where cp.phone_normalized = v_phone
           and cp.active = true
           and cp.contact_id <> v_contact.contact_id
      ) into v_phone_is_shared;

      if v_phone_is_shared then
        update public.crm_contact_phones
           set is_shared_phone = true
         where phone_normalized = v_phone
           and active = true
           and is_shared_phone = false;
      end if;

      insert into public.crm_contact_phones (
        contact_id, phone_normalized, is_primary, is_shared_phone, active
      ) values (
        v_contact.contact_id,
        v_phone,
        not exists (
          select 1 from public.crm_contact_phones p
           where p.contact_id = v_contact.contact_id and p.active = true and p.is_primary = true
        ),
        v_phone_is_shared,
        true
      )
      on conflict (contact_id, phone_normalized) do update
        set active = true,
            is_shared_phone = public.crm_contact_phones.is_shared_phone or excluded.is_shared_phone;
    end if;

    v_source_branch_id := coalesce(
      case
        when v_rec.project_branch_id is not null
             and exists (
               select 1 from public.attendance_branches b
                where b.branch_id = v_rec.project_branch_id
                  and b.active = true
             )
          then v_rec.project_branch_id
        else null
      end,
      (
        select public.crm__internal_user_primary_branch_id(rl.app_user_id)
          from public.direct_entry_app_user_recruiter_links rl
          join public.direct_entry_app_users u
            on u.app_user_id = rl.app_user_id
           and u.enabled = true
         where rl.recruiter_id = v_rec.recruiter_id
           and rl.is_current = true
           and rl.verified = true
           and not rl.suspended_by_account_disable
         order by rl.app_user_id asc
         limit 1
      )
    );

    insert into public.crm_care_cycles (
      contact_id, queue_state, stage,
      acquisition_source_channel, latest_source_channel, latest_source_at,
      target_project_id, target_industrial_park_id, source_branch_id,
      offboarding_origin_kind, offboarding_partner_name,
      offboarding_last_project_id, offboarding_last_off_date, offboarding_leave_reason,
      archived_to_stop_care,
      closed_at, close_reason_code, close_note,
      stop_care_at, stop_care_by_app_user_id, stop_care_reason_code, stop_care_note,
      created_at, updated_at
    ) values (
      v_contact.contact_id, 'CLOSED', 'CLOSED_NO_CONVERT',
      'OFFBOARDING', 'OFFBOARDING', v_now,
      null, null, v_source_branch_id,
      v_origin_kind, v_partner_name,
      v_rec.project_id, v_last_off_date, v_leave_reason_trimmed,
      true,
      v_now, 'DISCIPLINARY_OR_INELIGIBLE', v_dnc_reason,
      v_now, null, 'DISCIPLINARY_OR_INELIGIBLE', v_dnc_reason,
      v_now, v_now
    ) returning * into v_cycle;

    insert into public.crm_lead_sources (
      contact_id, care_cycle_id, source_channel, idempotency_source_key,
      offboarding_entry_id, raw_context, captured_at
    ) values (
      v_contact.contact_id, v_cycle.care_cycle_id, 'OFFBOARDING', v_idem_key,
      v_rec.entry_id, v_raw_context, v_now
    ) on conflict (idempotency_source_key) do nothing;

    insert into public.crm_assignment_events (
      care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
      actor_app_user_id, reason, metadata, created_at
    ) values (
      v_cycle.care_cycle_id,
      'MOVE_TO_STOP_CARE',
      null,
      null,
      null,
      v_dnc_reason,
      pg_catalog.jsonb_build_object(
        'event_id', new.event_id,
        'entry_id', v_rec.entry_id,
        'offboarding_origin_kind', v_origin_kind,
        'reason_code', 'DISCIPLINARY_OR_INELIGIBLE',
        'auto_excluded', true
      ),
      v_now
    );

    return null;
  end if;

  if v_has_dnc or v_has_open or v_has_recent_closed then
    return null;
  end if;

  -- Option A: Do not push phone-less offboarding workers into CRM / Kho Lead chung
  if v_phone is null then
    return null;
  end if;

  v_priority_user_id := null;
  if v_origin_kind <> 'VENDOR'
     and v_phone is not null
     and v_policy.auto_assign_offboarding_to_recruiter then
    v_priority_user_id := public.crm__internal_resolve_offboarding_priority_recruiter(v_rec.recruiter_id);
  elsif v_origin_kind = 'VENDOR'
     and v_phone is not null
     and v_policy.auto_assign_vendor_offboarding_to_pm
     and v_rec.project_id is not null then
    for v_lock_pm_id in
      select distinct u.app_user_id
        from public.direct_entry_project_manager_assignments a
        join public.direct_entry_app_user_recruiter_links rl
          on rl.recruiter_id = a.manager_recruiter_id
         and rl.is_current = true
         and rl.verified = true
         and not rl.suspended_by_account_disable
        join public.direct_entry_app_users u
          on u.app_user_id = rl.app_user_id
         and u.enabled = true
       where a.project_id = v_rec.project_id
         and a.is_current = true
         and a.revoked_at is null
         and public.salary_advance__internal_is_effective_project_manager(
               u.app_user_id,
               a.project_id,
               v_auth_date
             )
         and public.crm__internal_user_can_operate_leads(u.app_user_id)
       order by u.app_user_id asc
    loop
      perform pg_catalog.pg_advisory_xact_lock(
        public.crm__internal_lock_key('vendor_off_pm_cap_user:' || v_lock_pm_id::text)
      );
    end loop;

    v_priority_user_id := public.crm__internal_resolve_vendor_offboarding_priority_pm(
      v_rec.project_id,
      v_policy.vendor_offboarding_pm_daily_cap,
      '{}'::jsonb
    );
  end if;

  v_ingested := public.crm__internal_ingest_lead(
    p_source_channel => 'OFFBOARDING',
    p_idempotency_source_key => v_idem_key,
    p_full_name => v_name,
    p_phone => v_phone,
    p_offboarding_entry_id => v_rec.entry_id,
    p_worker_id => v_rec.root_worker_id,
    p_desired_project_id => null,
    p_raw_context => v_raw_context,
    p_assign_to_app_user_id => v_priority_user_id,
    p_captured_at => v_now
  );

  v_cycle_id := (v_ingested->>'care_cycle_id')::uuid;

  select c.*
    into v_cycle
    from public.crm_care_cycles c
   where c.care_cycle_id = v_cycle_id
   for update;

  if found then
    v_source_branch_id := coalesce(
      case
        when v_rec.project_branch_id is not null
             and exists (
               select 1 from public.attendance_branches b
                where b.branch_id = v_rec.project_branch_id
                  and b.active = true
             )
          then v_rec.project_branch_id
        else null
      end,
      public.crm__internal_user_primary_branch_id(v_priority_user_id),
      (
        select public.crm__internal_user_primary_branch_id(rl.app_user_id)
          from public.direct_entry_app_user_recruiter_links rl
          join public.direct_entry_app_users u
            on u.app_user_id = rl.app_user_id
           and u.enabled = true
         where rl.recruiter_id = v_rec.recruiter_id
           and rl.is_current = true
           and rl.verified = true
           and not rl.suspended_by_account_disable
         order by rl.app_user_id asc
         limit 1
      )
    );

    update public.crm_care_cycles c
       set offboarding_origin_kind = coalesce(c.offboarding_origin_kind, v_origin_kind),
           offboarding_partner_name = coalesce(c.offboarding_partner_name, v_partner_name),
           offboarding_last_project_id = coalesce(v_rec.project_id, c.offboarding_last_project_id),
           offboarding_last_off_date = coalesce(v_last_off_date, c.offboarding_last_off_date),
           offboarding_leave_reason = coalesce(v_leave_reason_trimmed, c.offboarding_leave_reason),
           source_branch_id = coalesce(c.source_branch_id, v_source_branch_id)
     where c.care_cycle_id = v_cycle_id
     returning * into v_cycle;

    if (v_ingested->>'dedup_outcome') in ('NEW_CONTACT_AND_CYCLE', 'REUSED_CONTACT_NEW_CYCLE') then
      if v_origin_kind = 'VENDOR' then
        if v_priority_user_id is not null and v_cycle.queue_state = 'ASSIGNED' then
          update public.crm_care_cycles c
             set assignment_origin = 'PRIORITY_OFFBOARDING_VENDOR_PM',
                 priority_reclaim_due_at = v_now + pg_catalog.make_interval(days => v_policy.vendor_offboarding_pm_priority_days)
           where c.care_cycle_id = v_cycle_id;

          insert into public.crm_assignment_events (
            care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
            actor_app_user_id, reason, metadata, created_at
          ) values (
            v_cycle_id,
            'PRIORITY_AUTO_ASSIGN',
            null,
            v_priority_user_id,
            null,
            'PRIORITY_OFFBOARDING_VENDOR_PM',
            pg_catalog.jsonb_build_object(
              'event_id', new.event_id,
              'entry_id', v_rec.entry_id,
              'project_id', v_rec.project_id,
              'offboarding_origin_kind', 'VENDOR',
              'priority_days', v_policy.vendor_offboarding_pm_priority_days,
              'daily_cap', v_policy.vendor_offboarding_pm_daily_cap
            ),
            v_now
          );
        else
          update public.crm_care_cycles c
             set queue_state = 'QUEUED',
                 assigned_app_user_id = null,
                 assigned_person_id = null,
                 assigned_at = null,
                 assignment_origin = null,
                 priority_reclaim_due_at = null
           where c.care_cycle_id = v_cycle_id;
        end if;
      elsif v_priority_user_id is not null and v_cycle.queue_state = 'ASSIGNED' then
        update public.crm_care_cycles c
           set assignment_origin = 'PRIORITY_OFFBOARDING_RECRUITER',
               priority_reclaim_due_at = v_now + pg_catalog.make_interval(days => v_policy.recruiter_offboarding_priority_days)
         where c.care_cycle_id = v_cycle_id;

        insert into public.crm_assignment_events (
          care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
          actor_app_user_id, reason, metadata, created_at
        ) values (
          v_cycle_id,
          'PRIORITY_AUTO_ASSIGN',
          null,
          v_priority_user_id,
          null,
          'PRIORITY_OFFBOARDING_RECRUITER',
          pg_catalog.jsonb_build_object(
            'event_id', new.event_id,
            'entry_id', v_rec.entry_id,
            'recruiter_id', v_rec.recruiter_id,
            'offboarding_origin_kind', v_origin_kind,
            'priority_days', v_policy.recruiter_offboarding_priority_days
          ),
          v_now
        );
      elsif v_phone is not null and v_cycle.queue_state = 'QUEUED' and v_policy.auto_weighted_dispatch_enabled then
        if v_source_branch_id is not null
           and public.crm__internal_branch_has_active_telesale(v_source_branch_id) then
          select coalesce(pg_catalog.array_agg(u.app_user_id order by u.app_user_id asc), array[]::uuid[])
            into v_branch_telesale_ids
            from public.crm_agent_dispatch_weights w
            join public.direct_entry_app_users u
              on u.app_user_id = w.app_user_id
             and u.enabled = true
           where w.is_telesale = true
             and w.auto_dispatch_enabled = true
             and w.allocation_weight > 0
             and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
             and public.crm__internal_user_can_operate_leads(u.app_user_id)
             and public.crm__internal_user_in_branches(u.app_user_id, array[v_source_branch_id]::uuid[]);

          if coalesce(pg_catalog.array_length(v_branch_telesale_ids, 1), 0) > 0 then
            v_weighted_user_id := public.crm__internal_pick_weighted_agent(
              v_cycle.previous_assigned_app_user_id, v_branch_telesale_ids, '{}'::jsonb
            );
          else
            v_weighted_user_id := null;
          end if;
        else
          v_weighted_user_id := public.crm__internal_pick_weighted_agent(
            v_cycle.previous_assigned_app_user_id, null, '{}'::jsonb
          );
        end if;
        if v_weighted_user_id is not null then
          update public.crm_care_cycles c
             set queue_state = 'ASSIGNED',
                 assigned_app_user_id = v_weighted_user_id,
                 assigned_person_id = public.crm__internal_resolve_active_person_id(v_weighted_user_id),
                 assigned_at = v_now,
                 assignment_origin = 'WEIGHTED_AUTO_DISPATCH',
                 priority_reclaim_due_at = null
           where c.care_cycle_id = v_cycle_id;

          insert into public.crm_assignment_events (
            care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
            actor_app_user_id, reason, metadata, created_at
          ) values (
            v_cycle_id,
            'WEIGHTED_AUTO_ASSIGN',
            null,
            v_weighted_user_id,
            null,
            'OFFBOARDING_FALLBACK_WEIGHTED_DISPATCH',
            pg_catalog.jsonb_build_object(
              'event_id', new.event_id,
              'entry_id', v_rec.entry_id,
              'offboarding_origin_kind', v_origin_kind
            ),
            v_now
          );
        end if;
      end if;
    end if;
  end if;

  return null;
exception
  when others then
    return null;
end;
$function$;

revoke all on function public.crm__internal_trg_employment_status_offboarding()
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 3: crm_reclaim_expired_priority_cycles_internal_v1(integer)
-- =============================================================================

commit;
