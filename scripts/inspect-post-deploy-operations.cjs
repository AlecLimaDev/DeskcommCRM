// Auditoria somente leitura, sem imprimir corpo, nome, telefone ou e-mail.
const { Pool } = require('pg');

const organizationId = 'd4bfd744-c050-4e56-8d20-94616e90b041';
const cutoff = '2026-09-08T19:42:46.771Z';
const deployedAt = '2026-09-09T16:08:55.000Z';
const v9PublishedAt = '2026-09-09T16:25:50.522Z';

async function main() {
  const pool = new Pool({ connectionString: process.env.SUPABASE_DB_URL });
  try {
    const conversations = await pool.query(
      `select
         dense_rank() over(order by m.conversation_id)::int as case_number,
         min(m.created_at) as first_event_at,
         max(m.created_at) as last_event_at,
         bool_and(c.created_at >= $2) as contact_is_new,
         bool_or(c.force_human) as force_human,
         count(*) filter(where m.direction='inbound')::int as inbound_count,
         array_agg(m.type order by m.created_at) filter(where m.direction='inbound') as inbound_types,
         count(*) filter(where m.direction='outbound' and m.sent_via='ai')::int as ai_outbound_count,
         bool_or(m.direction='outbound' and m.sent_via='ai' and
           m.body ~* '(assistente virtual|atendimento virtual|agente virtual|sou (uma )?ia|sou (um )?rob[oô])') as has_virtual_intro,
         bool_or(m.direction='inbound' and m.type='audio') as received_audio,
         count(*) filter(where m.direction='outbound' and m.sent_via='ai' and m.status in ('sent','delivered','read'))::int as ai_delivered_count
       from messages m join contacts c on c.id=m.contact_id and c.organization_id=m.organization_id
       where m.organization_id=$1 and m.created_at >= $3
       group by m.conversation_id`,
      [organizationId, cutoff, deployedAt],
    );

    const jobs = await pool.query(
      `select kind, status, count(*)::int as count, sum(attempts)::int as attempts
       from job_queue where organization_id=$1 and created_at >= $2
       group by kind,status order by kind,status`,
      [organizationId, deployedAt],
    );
    const llm = await pool.query(
      `select purpose, status, model, count(*)::int as calls,
              coalesce(sum(input_tokens),0)::int as input_tokens,
              coalesce(sum(output_tokens),0)::int as output_tokens,
              coalesce(sum(cost_cents),0)::numeric as cost_cents
       from llm_calls where organization_id=$1 and created_at >= $2
       group by purpose,status,model order by purpose,status,model`,
      [organizationId, deployedAt],
    );
    const tools = await pool.query(
      `select coalesce(metadata->>'tool_name','none') as tool_name, count(*)::int as count
       from event_log where organization_id=$1 and created_at >= $2
         and event_type in ('ai.tool_called','ai.handoff_triggered')
       group by coalesce(metadata->>'tool_name','none') order by tool_name`,
      [organizationId, deployedAt],
    );
    const handoffs = await pool.query(
      `select status, count(*)::int as count
       from agent_inbox_items where organization_id=$1 and kind='handoff' and created_at >= $2
       group by status order by status`,
      [organizationId, deployedAt],
    );
    const ledger = await pool.query(
      `select status, count(*)::int as count
       from send_ledger where organization_id=$1 and created_at >= $2
       group by status order by status`,
      [organizationId, deployedAt],
    );
    const crm = await pool.query(
      `select type, count(*)::int as count
       from crm_lead_activities where organization_id=$1 and performed_at >= $2
       group by type order by type`,
      [organizationId, deployedAt],
    );
    const sinceV9 = await pool.query(
      `select
         count(*) filter(where direction='inbound')::int as inbound,
         count(*) filter(where direction='outbound' and sent_via='ai')::int as ai_outbound,
         count(*) filter(where direction='outbound' and sent_via='ai' and
           body ~* '(assistente virtual|atendimento virtual|agente virtual|sou (uma )?ia|sou (um )?rob[oô])')::int as prohibited_introductions,
         count(*) filter(where direction='inbound' and type='audio')::int as audio
       from messages where organization_id=$1 and created_at >= $2`,
      [organizationId, v9PublishedAt],
    );
    process.stdout.write(`${JSON.stringify({
      conversations: conversations.rows,
      jobs: jobs.rows,
      llm: llm.rows,
      tools: tools.rows,
      handoffs: handoffs.rows,
      send_ledger: ledger.rows,
      crm_activities: crm.rows,
      since_v9: sinceV9.rows[0],
    }, null, 2)}\n`);
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
