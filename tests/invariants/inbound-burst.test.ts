import { afterAll, beforeAll, expect, it } from 'vitest';
import pg from 'pg';
import { drainTick } from '@/lib/agent-engine/edge/crm/drain';
import { inboundIsCurrent } from '@/lib/agent-engine/agent/inbound-current';
import { createReplyGuard } from '@/lib/agent-engine/agent/reply-guard';
import { isLeadInHandoff } from '@/lib/agent-engine/agent/human-handoff';
import { createLogger } from '@/lib/agent-engine/obs/logger';

if (!process.env.TEST_DB_CONTAINER) throw new Error('Use pnpm test:db');
const pool = new pg.Pool({ connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres` });
const org = 'bbbbbbbb-0000-4000-8000-000000000001';
const org2 = 'bbbbbbbb-0000-4000-8000-000000000002';
const contact = 'bbbbbbbb-0000-4000-8000-000000000003';
const channel = 'bbbbbbbb-0000-4000-8000-000000000004';
const conv = 'bbbbbbbb-0000-4000-8000-000000000005';
const knobs = {batchSize: 20,intervalMs: 0,idleIntervalMs: 0,debounceMs: 15000,reapTimeoutMs: 60000};
const log = createLogger();
beforeAll(async () => {
  await pool.query(`insert into organizations(id,slug,legal_name,display_name) values
    ($1,'burst-one','Teste','Teste'),($2,'burst-two','Teste','Teste')`, [org, org2]);
  await pool.query(`insert into contacts(id,organization_id,name) values($1,$2,'Contato de teste')`, [contact, org]);
  await pool.query(`insert into channel_sessions(id,organization_id,provider,waha_session_name,status,webhook_secret_encrypted)
    values($1,$2,'waha','burst-test','WORKING','\\x00')`, [channel, org]);
  await pool.query(`insert into conversations(id,organization_id,contact_id,channel_session_id,status,is_group)
    values($1,$2,$3,$4,'open',false)`, [conv,org,contact,channel]);
  // Roteador elegível é suficiente para o drain; nenhum modelo é chamado nesta prova.
  const a = (await pool.query(`insert into ai_agents(organization_id,name,system_prompt) values($1,'Teste','Teste') returning id`,[org])).rows[0].id;
  await pool.query(`insert into ai_routers(organization_id,name,channel_session_id,is_active,fallback_agent_id)
    values($1,'Teste',$2,true,$3)`, [org,channel,a]);
});
afterAll(async () => { await pool.end(); });
async function receive(seconds: number) {
  const id = (await pool.query(`insert into messages(organization_id,conversation_id,channel_session_id,contact_id,
    type,direction,status,body,sent_via,sent_at) values($1,$2,$3,$4,'text','inbound','delivered','Teste','external_device',
    now()+make_interval(secs=>$5)) returning id`,[org,conv,channel,contact,seconds])).rows[0].id as string;
  await pool.query(`insert into event_log(organization_id,event_type,entity_kind,entity_id,payload,status)
    values($1,'ai_agent.dispatch_requested','message',$2,$3,'pending')`,[org,id,JSON.stringify({
    conversation_id:conv,channel_session_id:channel,contact_id:contact,inbound_message_id:id,
  })]);
  return id;
}
it('rajada, pendente vencido, isolamento, retry e humano — sem nenhum envio externo', async () => {
  await receive(0); await receive(1); await receive(2); const latest = await receive(3);
  await drainTick(pool,knobs,log);
  let jobs = (await pool.query(`select * from job_queue where organization_id=$1`,[org])).rows;
  expect(jobs).toHaveLength(1);
  expect(jobs[0].payload.inbound_message_id).toBe(latest);
  // Novo inbound quando o job venceu mas está esperando outro turno: agrega, não duplica.
  await pool.query(`update job_queue set run_after=now()-interval '1 minute' where organization_id=$1`,[org]);
  const newer = await receive(4);
  await drainTick(pool,knobs,log);
  jobs = (await pool.query(`select * from job_queue where organization_id=$1`,[org])).rows;
  expect(jobs).toHaveLength(1);
  expect(jobs[0].payload.inbound_message_id).toBe(newer);
  expect(jobs[0].run_after.getTime()).toBeGreaterThan(Date.now());
  const ids = {organizationId:org,conversationId:conv,messageId:newer,jobId:jobs[0].id as string};
  expect(await inboundIsCurrent(pool,{...ids,organizationId:org2})).toBe(false);
  expect(await inboundIsCurrent(pool,{...ids,messageId:latest})).toBe(false);
  expect(await inboundIsCurrent(pool,ids)).toBe(true);
  await pool.query(`insert into send_ledger(organization_id,contact_id,job_id,seq,body_hash,status)
    values($1,$2,$3,1,'burst-test-accepted','accepted')`,[org,contact,jobs[0].id]);
  let sends = 0;
  await createReplyGuard(pool,ids,()=>false)(async()=>{sends++;});
  expect(sends).toBe(0);
  expect(await inboundIsCurrent(pool,{...ids,jobId:undefined})).toBe(false);
  await pool.query(`update contacts set force_human=true where organization_id=$1 and id=$2`,[org,contact]);
  expect(await isLeadInHandoff(pool,org,contact)).toBe(true);
  expect(await isLeadInHandoff(pool,org2,contact)).toBe(false);
});
