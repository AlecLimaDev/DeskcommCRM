// Operação autorizada em 2026-09-09. Sem envio e sem leitura de PII.
const { Pool } = require('pg');
const org = 'd4bfd744-c050-4e56-8d20-94616e90b041';
const cutoff = '2026-09-08T19:42:46.771Z';
const ruleId = 'f6b4a3dc-79ef-49ee-b9e4-81d72d53d1d7';
const tag = 'followup-novos-2026-09-08';
async function main() {
  const pool = new Pool({ connectionString: process.env.SUPABASE_DB_URL });
  const db = await pool.connect();
  try {
    await db.query('begin');
    const old = await db.query(`select id, force_human, tags,
      source_metadata->'automation_legacy_excluded' as prior_exclusion
      from contacts where organization_id=$1 and created_at<$2 for update`, [org, cutoff]);
    const rules = await db.query('select id,conditions from automation_rules where organization_id=$1 and id=$2 for update', [org, ruleId]);
    if (old.rowCount !== 50 || rules.rowCount !== 1) throw new Error('escopo mudou; transação cancelada');
    // Backup durável e auditável ANTES das mudanças, na mesma transação.
    await db.query(`insert into api_audit_log
      (organization_id,action,resource_type,resource_id,bypassed_rls,metadata)
      values($1,'agent.legacy_contacts_protected','automation_rule',$2,true,$3)`,
      [org, ruleId, { cutoff, authorization: 'Solicitação explícita: nenhum envio a contato antigo', before_contacts: old.rows, before_rules: rules.rows }]);
    const result = await db.query(`update contacts set force_human=true,
      tags=array_remove(tags,$3),
      source_metadata=coalesce(source_metadata,'{}'::jsonb)||'{"automation_legacy_excluded":true}'::jsonb
      where organization_id=$1 and created_at<$2 returning id`, [org, cutoff, tag]);
    await db.query(`update automation_rules set conditions=$3,updated_at=now()
      where organization_id=$1 and id=$2`, [org, ruleId, JSON.stringify([
      {field:'contact.source_metadata.automation_legacy_excluded',op:'neq',value:'true'},
      {field:'contact.force_human',op:'eq',value:'false'},
      {field:'contact.is_blocked',op:'eq',value:'false'},
    ])]);
    const pending = await db.query(`select count(*)::int as n from job_queue j join contacts c
      on c.organization_id=j.organization_id and c.id=j.contact_id
      where j.organization_id=$1 and c.created_at<$2 and j.status in ('pending','running')`, [org, cutoff]);
    if (pending.rows[0].n !== 0) throw new Error('há job antigo ativo; precisa de resolução antes de concluir');
    await db.query('commit');
    process.stdout.write(JSON.stringify({protected:result.rowCount,rule_restricted:true,old_active_jobs:0})+'\n');
  } catch (err) { await db.query('rollback'); throw err; }
  finally {db.release(); await pool.end();}
}
main().catch(err=>{process.stderr.write(err.message+'\n');process.exitCode=1;});
