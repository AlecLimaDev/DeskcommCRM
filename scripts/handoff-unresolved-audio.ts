// Corrige atendimentos novos que ja enviaram audio e ainda nao foram passados
// ao humano. Nao envia mensagem e nao imprime PII.
import pg from 'pg';

import { loadEnv } from '@/lib/agent-engine/env';
import { performHumanHandoff } from '@/lib/agent-engine/agent/human-handoff';
import { createLogger } from '@/lib/agent-engine/obs/logger';

const organizationId = 'd4bfd744-c050-4e56-8d20-94616e90b041';
const cutoff = '2026-09-08T19:42:46.771Z';

async function main(): Promise<void> {
  const env = loadEnv();
  const pool = new pg.Pool({ connectionString: env.SUPABASE_DB_URL });
  const log = createLogger();
  try {
    const { rows } = await pool.query<{ contact_id: string; conversation_id: string }>(
      `select distinct on (m.contact_id) m.contact_id, m.conversation_id
       from messages m join contacts c on c.id=m.contact_id and c.organization_id=m.organization_id
       where m.organization_id=$1 and c.created_at >= $2 and not c.force_human
         and m.direction='inbound' and m.type='audio'
       order by m.contact_id, m.created_at desc`,
      [organizationId, cutoff],
    );
    if (rows.length !== 1) {
      throw new Error(`escopo inesperado: ${rows.length} atendimentos novos com audio sem handoff`);
    }
    for (const row of rows) {
      await performHumanHandoff(
        pool,
        { tenantId: organizationId, leadId: row.contact_id, conversationId: row.conversation_id },
        {
          reason: 'inbound_audio',
          conversationSummary: 'O contato enviou uma mensagem de voz e precisa de atendimento humano.',
          inboxTitle: 'Áudio recebido — atendimento humano necessário',
          log,
        },
      );
    }
    const verification = await pool.query<{
      handed_off: number;
      active_jobs: number;
      live_followups: number;
      open_handoffs: number;
    }>(
      `select
         count(*) filter(where c.force_human)::int as handed_off,
         (select count(*)::int from job_queue j where j.organization_id=$1
            and j.contact_id=any($3::uuid[]) and j.status in ('pending','running')) as active_jobs,
         (select count(*)::int from followup_enrollments f where f.organization_id=$1
            and f.contact_id=any($3::uuid[]) and f.status in ('active','waiting_reply')) as live_followups,
         (select count(*)::int from agent_inbox_items i where i.organization_id=$1
            and i.kind='handoff' and i.ref_id=any($3::uuid[]) and i.status='open') as open_handoffs
       from contacts c where c.organization_id=$1 and c.id=any($3::uuid[]) and c.created_at >= $2`,
      [organizationId, cutoff, rows.map((row) => row.contact_id)],
    );
    process.stdout.write(`${JSON.stringify({
      corrected_attendances: rows.length,
      ...verification.rows[0],
      messages_sent: 0,
    })}\n`);
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
