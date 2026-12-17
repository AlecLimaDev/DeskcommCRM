// Diagnostico somente leitura da apresentacao e do tratamento de audio.
const { Pool } = require('pg');

const organizationId = 'd4bfd744-c050-4e56-8d20-94616e90b041';
const agentId = '2094fe13-a021-45e8-aa20-a63f33d53a2c';

async function main() {
  const pool = new Pool({ connectionString: process.env.SUPABASE_DB_URL });
  try {
    const { rows } = await pool.query(
      `select a.published_version_id, v.version_number, v.system_prompt,
              v.handoff_keywords, v.multimodal_input, v.trigger_config,
              (select count(*)::int from organizations) as organizations_total,
              (select count(*)::int from ai_agents where published_version_id is not null and archived_at is null) as published_agents_total,
              (select pv.content from playbook_pointers pp join playbook_versions pv on pv.id=pp.version_id
                where pp.organization_id is null and pp.layer='platform') as platform_prompt
       from ai_agents a join ai_agent_versions v on v.id=a.published_version_id
       where a.organization_id=$1 and a.id=$2`,
      [organizationId, agentId],
    );
    const row = rows[0];
    if (!row) throw new Error('agente publicado nao encontrado');
    const versions = await pool.query(
      `select id, version_number, status, published_at, created_at,
              system_prompt ilike '%assistente virtual%' as mentions_virtual
       from ai_agent_versions where organization_id=$1 and agent_id=$2
       order by version_number desc`,
      [organizationId, agentId],
    );
    process.stdout.write(`${JSON.stringify({ current: row, versions: versions.rows }, null, 2)}\n`);
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
