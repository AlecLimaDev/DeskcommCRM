// Verificacao somente leitura do atendimento em producao. Nao le corpo nem PII.
const { Pool } = require('pg');

const organizationId = 'd4bfd744-c050-4e56-8d20-94616e90b041';
const channelId = '529752f1-f059-4e9f-b387-9b3b7583d98d';
const agentId = '2094fe13-a021-45e8-aa20-a63f33d53a2c';
const pointerId = 'af5a6190-3d42-41a7-8ed4-d7f825807c6b';
const ruleId = 'f6b4a3dc-79ef-49ee-b9e4-81d72d53d1d7';
const cutoff = '2026-09-08T19:42:46.771Z';
const deployedAt = '2026-09-09T16:08:55.000Z';
const eligibilityTag = 'followup-novos-2026-09-08';

async function one(db, sql, params = []) {
  const { rows } = await db.query(sql, params);
  return rows[0];
}

async function main() {
  const pool = new Pool({ connectionString: process.env.SUPABASE_DB_URL });
  const db = await pool.connect();
  try {
    const contacts = await one(db, `
      select
        count(*) filter (where created_at < $2)::int as old_total,
        count(*) filter (where created_at < $2 and force_human)::int as old_force_human,
        count(*) filter (where created_at < $2 and $3 = any(tags))::int as old_tagged,
        count(*) filter (where created_at < $2 and source_metadata->>'automation_legacy_excluded' = 'true')::int as old_excluded,
        count(*) filter (where created_at >= $2)::int as new_total,
        count(*) filter (where created_at >= $2 and not force_human and not is_blocked)::int as new_eligible
      from contacts where organization_id = $1`,
      [organizationId, cutoff, eligibilityTag],
    );

    const jobs = await one(db, `
      select
        count(*) filter (where c.created_at < $2 and j.status in ('pending','running'))::int as old_active,
        count(*) filter (where c.created_at < $2 and j.status = 'failed')::int as old_failed_terminal,
        count(*) filter (where c.created_at >= $2 and j.status in ('pending','running'))::int as new_active
      from job_queue j
      join contacts c on c.organization_id=j.organization_id and c.id=j.contact_id
      where j.organization_id=$1`, [organizationId, cutoff]);

    const enrollments = await one(db, `
      select
        count(*) filter (where c.created_at < $3 and e.status in ('active','waiting_reply'))::int as old_live,
        count(*) filter (where c.created_at >= $3 and e.status in ('active','waiting_reply'))::int as new_live
      from followup_enrollments e
      join contacts c on c.organization_id=e.organization_id and c.id=e.contact_id
      where e.organization_id=$1 and e.pointer_id=$2`, [organizationId, pointerId, cutoff]);

    const followup = await one(db, `select status, handoff_policy, trigger_config
      from followup_flow_pointers where organization_id=$1 and id=$2`, [organizationId, pointerId]);
    const automation = await one(db, `select is_active, conditions, actions
      from automation_rules where organization_id=$1 and id=$2`, [organizationId, ruleId]);
    const channel = await one(db, `select
      s.status as runtime_status,
      h.status as circuit_observed_status,
      coalesce(h.health_hold_active, false) as health_hold_active,
      h.health_hold_reason,
      h.health_released_at is not null as was_released
      from channel_sessions s
      left join channel_session_health h
        on h.organization_id=s.organization_id and h.channel_session_id=s.id
      where s.organization_id=$1 and s.id=$2`, [organizationId, channelId]);
    const agent = await one(db, `select v.id as version_id, v.version_number, v.published_at, v.status, v.provider, v.model, v.credential_id,
      exists(select 1 from ai_provider_credentials c
        where c.organization_id=v.organization_id and c.id=v.credential_id
          and c.provider=v.provider and c.is_active and c.validated_at is not null) as credential_ready
      , not (v.system_prompt ilike '%apresente-se%atendimento virtual%') as no_virtual_intro
      , v.handoff_keywords @> array['[audio]','ele enviou um áudio','mensagem de voz']::text[] as audio_handoff_ready
      , exists(select 1 from playbook_pointers pp join playbook_versions pv on pv.id=pp.version_id
          where pp.organization_id is null and pp.layer='platform'
            and pv.content not ilike '%apresente-se como assistente virtual%') as platform_no_virtual_intro
      from ai_agents a join ai_agent_versions v on v.id=a.published_version_id
      where a.organization_id=$1 and a.id=$2`, [organizationId, agentId]);

    const recent = await one(db, `select
      count(*) filter (where direction='inbound')::int as inbound,
      count(*) filter (where direction='outbound' and sent_via='ai')::int as ai_outbound
      from messages where organization_id=$1 and created_at >= $2`, [organizationId, deployedAt]);
    const costs = await one(db, `select
      count(*)::int as calls,
      count(*) filter (where cost_cents is not null)::int as calls_with_cost,
      coalesce(sum(cost_cents),0)::numeric as cost_cents
      from llm_calls where organization_id=$1 and created_at >= $2`, [organizationId, deployedAt]);
    const duplicateReplies = await one(db, `select count(*)::int as bursts_with_multiple_ai_replies from (
      select j.id
      from job_queue j join send_ledger s on s.job_id=j.id and s.status='accepted'
      where j.organization_id=$1 and j.created_at >= $2
      group by j.id having count(*) > 1
    ) q`, [organizationId, deployedAt]);

    process.stdout.write(`${JSON.stringify({
      cutoff,
      deployed_at: deployedAt,
      contacts,
      jobs,
      followup_enrollments: enrollments,
      followup,
      automation,
      channel,
      agent,
      since_deploy: { messages: recent, llm: costs, duplicate_replies: duplicateReplies },
    }, null, 2)}\n`);
  } finally {
    db.release();
    await pool.end();
  }
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
