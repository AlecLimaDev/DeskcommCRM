import type { Queryable } from '../queue/queue';

/** Eventos atrasados e já respondidos não abrem outro atendimento. Falha de DB propaga. */
export async function inboundIsCurrent(db: Queryable, input: {
  organizationId: string; conversationId: string; messageId: string; jobId?: string;
}): Promise<boolean> {
  const { rows } = await db.query<{ id: string; answered: boolean }>(
    `select m.id, exists (
       select 1 from job_queue j join send_ledger s
         on s.organization_id=j.organization_id and s.job_id=j.id
       where j.organization_id=$1::uuid and j.kind='inbound_turn'
         and j.payload->>'conversation_id'=($2::uuid)::text
         and j.payload->>'inbound_message_id'=m.id::text
         and ($3::uuid is null or j.id<>$3::uuid) and s.status='accepted'
     ) as answered
     from messages m where m.organization_id=$1::uuid and m.conversation_id=$2::uuid
       and m.direction='inbound'
     order by coalesce(m.sent_at,m.created_at) desc,m.created_at desc,m.id desc limit 1`,
    [input.organizationId, input.conversationId, input.jobId ?? null],
  );
  return rows[0]?.id === input.messageId && !rows[0].answered;
}
