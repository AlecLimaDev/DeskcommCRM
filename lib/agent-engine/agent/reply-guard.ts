import type { Queryable } from '../queue/queue';
import { inboundIsCurrent } from './inbound-current';

/** Uma resposta lógica por turno, inclusive quando o modelo chama tools em paralelo. */
export function createReplyGuard(db: Queryable, input: {
  organizationId: string; conversationId: string; messageId: string; jobId: string;
}, hasAcceptedSend: () => boolean) {
  let busy = false;
  return async <T>(send: () => Promise<T>) => {
    if (busy || hasAcceptedSend()) return {
      ok: false, error: { code: 'reply_already_sent', message: 'A resposta deste turno já foi enviada ou está em andamento. Encerre o turno sem outro envio.' },
    };
    busy = true;
    try {
      if (!(await inboundIsCurrent(db, input))) return {
        ok: false, error: { code: 'inbound_superseded', message: 'Chegou uma mensagem mais recente ou já respondida. Encerre este turno; o próximo atenderá o contexto atualizado.' },
      };
      // Em retry, a resposta pode ter saído antes da falha do checkpoint.
      // Não gerar outro corpo/mais bolhas: o ledger é a confirmação durável.
      const { rows } = await db.query<{ sent: boolean }>(
        `select exists(select 1 from send_ledger where organization_id=$1
         and job_id=$2 and status='accepted') as sent`, [input.organizationId, input.jobId],
      );
      if (rows[0]?.sent) return {
        ok: true, status: 'ja_enviada', message: 'A resposta deste atendimento já saiu em uma tentativa anterior. Apenas conclua o registro; não envie novamente.',
      };
      return await send();
    } finally { busy = false; }
  };
}
