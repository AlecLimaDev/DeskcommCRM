-- A pausa do contato é o estado que o atendimento automático já consulta.
create or replace function public.fn_pause_ai_after_human_reply()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if old.status in ('sent', 'delivered', 'read') then
      return new; -- Uma confirmação de leitura não reabre o atendimento humano.
    end if;
  end if;

  if new.sent_via = 'external_device' and not exists (
    select 1
      from public.webhook_events_log w
     where w.organization_id = new.organization_id
       and w.channel_session_id = new.channel_session_id
       and w.provider = 'waha'
       and w.event_type = 'message.any'
       and w.external_id = new.external_id
       and w.payload_parsed #>> '{payload,fromMe}' = 'true'
       and w.payload_parsed #>> '{payload,source}' = 'app'
  ) then
    -- O webhook também recebe o eco do envio por API antes da conciliação.
    return new;
  end if;

  update public.contacts co
     set force_human = true
    from public.conversations c
   where c.id = new.conversation_id
     and c.organization_id = new.organization_id
     and c.channel_session_id = new.channel_session_id
     and c.contact_id = new.contact_id
     and not c.is_group
     and co.organization_id = c.organization_id
     and co.id = c.contact_id
     and not co.force_human;

  return new;
end;
$$;

revoke execute on function public.fn_pause_ai_after_human_reply()
  from public, anon, authenticated, service_role;

drop trigger if exists trg_messages_pause_ai_after_human_reply on public.messages;
create trigger trg_messages_pause_ai_after_human_reply
  after insert or update of status on public.messages
  for each row when (
    new.direction = 'outbound'
    and new.sent_via in ('user', 'external_device')
    and new.status in ('sent', 'delivered', 'read')
    and new.type not in ('reaction', 'system')
  )
  execute function public.fn_pause_ai_after_human_reply();

create or replace function public.fn_pause_ai_after_human_assignment()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  update public.contacts co
     set force_human = true
    from public.conversations c
   where c.id = new.conversation_id
     and c.organization_id = new.organization_id
     and c.assigned_to_user_id = new.to_user_id
     and not c.is_group
     and co.organization_id = c.organization_id
     and co.id = c.contact_id
     and not co.force_human;

  return new;
end;
$$;

revoke execute on function public.fn_pause_ai_after_human_assignment()
  from public, anon, authenticated, service_role;

drop trigger if exists trg_assignment_pause_ai_after_human_assignment on public.conversation_assignment_events;
create trigger trg_assignment_pause_ai_after_human_assignment
  after insert on public.conversation_assignment_events
  for each row when (
    new.to_user_id is not null and new.reason in ('claim', 'transfer')
  )
  execute function public.fn_pause_ai_after_human_assignment();
