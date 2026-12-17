import { expect, it, vi } from 'vitest';
import type { Queryable } from '../queue/queue';
import { inboundIsCurrent } from './inbound-current';
import { createReplyGuard } from './reply-guard';

const input = { organizationId: 'org', conversationId: 'conv', messageId: 'msg', jobId: 'job' };
function database(latest = 'msg', answered = false, sent = false) {
  return { query: vi.fn(async (sql: string) => ({ rows: sql.includes('as answered')
    ? [{ id: latest, answered }] : [{ sent }] })) } as unknown as Queryable;
}
it('descarta mensagem superada, ausente e já respondida, mas aceita a atual', async () => {
  expect(await inboundIsCurrent(database(), input)).toBe(true);
  expect(await inboundIsCurrent(database('new'), input)).toBe(false);
  expect(await inboundIsCurrent(database('msg', true), input)).toBe(false);
  expect(await inboundIsCurrent({ query: vi.fn(async () => ({ rows: [] })) } as unknown as Queryable, input)).toBe(false);
});
it('não envia quando uma mensagem nova chega durante a geração', async () => {
  const send = vi.fn();
  const out = await createReplyGuard(database('new'), input, () => false)(send);
  expect(out).toMatchObject({ error: { code: 'inbound_superseded' } });
  expect(send).not.toHaveBeenCalled();
});
it('não envia de novo após checkpoint falhar e o job ser repetido', async () => {
  const send = vi.fn();
  const out = await createReplyGuard(database('msg', false, true), input, () => false)(send);
  expect(out).toMatchObject({ status: 'ja_enviada' });
  expect(send).not.toHaveBeenCalled();
});
it('serializa tools paralelas e impede uma segunda resposta no mesmo turno', async () => {
  let accepted = false;
  const guard = createReplyGuard(database(), input, () => accepted);
  const send = vi.fn(async () => { accepted = true; return { ok: true }; });
  await Promise.all([guard(send), guard(send)]);
  await guard(send);
  expect(send).toHaveBeenCalledTimes(1);
});
it('permite reescrever após veto antes de sair uma mensagem', async () => {
  const guard = createReplyGuard(database(), input, () => false);
  const send = vi.fn(async () => ({ ok: false }));
  await guard(send); await guard(send);
  expect(send).toHaveBeenCalledTimes(2);
});
it('erro no banco falha fechado e não envia', async () => {
  const send = vi.fn();
  const db = { query: vi.fn(async () => { throw new Error('DB indisponível'); }) } as unknown as Queryable;
  await expect(createReplyGuard(db, input, () => false)(send)).rejects.toThrow('DB indisponível');
  expect(send).not.toHaveBeenCalled();
});
