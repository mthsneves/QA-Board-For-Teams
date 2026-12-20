import { useEffect, useRef, useState } from 'react';
import { BugCard } from '../../types/models';
import { listBugs, updateBug } from '../../db/database';
import { confirmMondayReview, prepareMondayReview } from './mondayClient';
import {
  columnLabels,
  CP_BOARD_ID,
  MondayBoard,
  MondayColumn,
  MondayDraft,
  MondayItem,
  MondayMode,
  MondayReview,
} from './models';

interface Props {
  board: MondayBoard;
  items: MondayItem[];
  mode: MondayMode;
  sourceBug?: BugCard;
  onClose: () => void;
  onCreated: (item: MondayItem) => void;
}

const WRITABLE_TYPES = new Set([
  'text',
  'long_text',
  'status',
  'dropdown',
  'numbers',
  'people',
  'board_relation',
  'date',
]);

function encodeField(column: MondayColumn, raw: string): unknown {
  if (column.type === 'long_text') return { text: raw };
  if (column.type === 'status') return { label: raw };
  if (column.type === 'dropdown') return { labels: [raw] };
  if (column.type === 'board_relation') return { item_ids: [raw] };
  if (column.type === 'date') return { date: raw };
  if (column.type === 'people') {
    const ids = raw.split(',').map((id) => id.trim());
    if (ids.some((id) => !/^\d+$/.test(id) || !Number.isSafeInteger(Number(id)))) {
      throw new Error('Responsáveis: informe IDs numéricos de usuários, separados por vírgula.');
    }
    return { personsAndTeams: ids.map((id) => ({ id: Number(id), kind: 'person' })) };
  }
  if (column.type === 'numbers' && !Number.isFinite(Number(raw)))
    throw new Error(`${column.title}: informe um número válido.`);
  return raw;
}

export function MondayCreateModal({ board, items, mode, sourceBug, onClose, onCreated }: Props) {
  const [name, setName] = useState(sourceBug?.title ?? '');
  const [groupId, setGroupId] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [review, setReview] = useState<MondayReview | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<MondayItem | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [sendAttempted, setSendAttempted] = useState(false);
  const sending = useRef(false);
  const dialog = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.focus();
    return () => previous?.focus();
  }, []);

  const writable = board.columns.filter((column) => WRITABLE_TYPES.has(column.type));
  const setField = (id: string, value: string) =>
    setFields((previous) => ({ ...previous, [id]: value }));

  const prepare = async () => {
    setBusy(true);
    setError('');
    try {
      if (sourceBug?.external_provider)
        throw new Error('Este card já possui vínculo externo. Não será criado outro.');
      const columnValues: Record<string, unknown> = {};
      for (const column of writable) {
        const raw = fields[column.id]?.trim();
        if (raw) columnValues[column.id] = encodeField(column, raw);
      }
      const draft: MondayDraft = {
        board_id: CP_BOARD_ID,
        group_id: groupId,
        item_name: name.trim(),
        column_values: columnValues,
      };
      setReview(await prepareMondayReview(mode, draft, board));
      setAcknowledged(false);
    } catch (cause) {
      setError(String(cause instanceof Error ? cause.message : cause));
    } finally {
      setBusy(false);
    }
  };

  const confirm = async () => {
    if (!review || !acknowledged || sending.current || created || sendAttempted) return;
    sending.current = true;
    setSendAttempted(true);
    setBusy(true);
    setError('');
    try {
      if (sourceBug && mode === 'live') {
        const current = (await listBugs()).find((bug) => bug.id === sourceBug.id);
        if (!current || current.external_provider) {
          throw new Error(
            'O card local foi removido ou já recebeu um vínculo. Nada foi enviado à monday.',
          );
        }
      }
      const item = await confirmMondayReview(mode, review.review_id);
      setCreated(item);
      if (sourceBug && mode === 'live') {
        try {
          const current = (await listBugs()).find((bug) => bug.id === sourceBug.id);
          if (!current || current.external_provider)
            throw new Error('Vínculo local alterado durante a revisão.');
          await updateBug(sourceBug.id, {
            external_provider: 'monday',
            external_ticket_key: item.id,
            external_ticket_url: item.url,
            external_status: '',
          });
        } catch {
          setError(
            `Card ${item.id} criado na monday, mas o vínculo local não foi salvo. Guarde o ID; não reenvie.`,
          );
        }
      }
      onCreated(item);
    } catch (cause) {
      setError(String(cause instanceof Error ? cause.message : cause));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  const control = 'w-full rounded-lg border border-slate-500/40 bg-transparent px-3 py-2 text-sm';
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4">
      <div
        ref={dialog}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Criar card na monday"
        className="w-full max-w-3xl max-h-[90vh] overflow-y-auto rounded-2xl bg-slate-900 text-slate-100 border border-slate-700 p-6 space-y-4"
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !busy) onClose();
          if (event.key === 'Tab') {
            const controls = dialog.current?.querySelectorAll<HTMLElement>(
              'button:not(:disabled), input:not(:disabled), textarea, select, a[href]',
            );
            if (!controls?.length) return;
            const first = controls[0];
            const last = controls[controls.length - 1];
            if (
              event.shiftKey &&
              (document.activeElement === first || document.activeElement === dialog.current)
            ) {
              event.preventDefault();
              last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault();
              first.focus();
            }
          }
        }}
      >
        <h2 className="text-lg font-bold">
          {created
            ? 'Criação concluída'
            : review
              ? 'Revisar envio para monday'
              : 'Criar card na monday'}
        </h2>
        <p className="text-sm text-slate-300">
          {board.name} · {board.id}
        </p>
        <p className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200">
          {mode === 'demo'
            ? 'Modo demonstrativo: nada será enviado à monday.'
            : 'Modo real: somente “Confirmar e criar” enviará os dados revisados à monday. A criação pode acionar automações já existentes no board.'}
        </p>
        {error && (
          <p role="alert" className="text-sm text-rose-300">
            {error}
          </p>
        )}
        {created ? (
          <div className="space-y-3">
            <p role="status">
              {mode === 'demo' ? 'Card simulado' : 'Card criado na monday'}: {created.name} · ID{' '}
              {created.id}
            </p>
            {created.url && /^https:\/\/[^/]+\.monday\.com\//.test(created.url) && (
              <a
                href={created.url}
                target="_blank"
                rel="noreferrer"
                className="text-indigo-300 underline"
              >
                Abrir card na monday
              </a>
            )}
            <button onClick={onClose} className="block rounded-lg bg-indigo-600 px-4 py-2">
              Fechar
            </button>
          </div>
        ) : review ? (
          <>
            {sendAttempted && !busy && (
              <p className="text-sm text-amber-200">
                O envio já foi tentado. Consulte os cards do CP antes de preparar uma nova criação;
                não há reenvio automático.
              </p>
            )}
            <dl className="space-y-2 text-sm">
              <div>
                <dt className="font-bold">Título</dt>
                <dd>{review.draft.item_name}</dd>
              </div>
              <div>
                <dt className="font-bold">Grupo</dt>
                <dd>
                  {board.groups.find((group) => group.id === review.draft.group_id)?.title} ·{' '}
                  {review.draft.group_id}
                </dd>
              </div>
              {Object.entries(review.draft.column_values).map(([id, value]) => (
                <div key={id}>
                  <dt className="font-bold">
                    {board.columns.find((column) => column.id === id)?.title} · {id}
                  </dt>
                  <dd className="whitespace-pre-wrap break-words">
                    {fields[id]}
                    <pre className="text-xs text-slate-400">{JSON.stringify(value, null, 2)}</pre>
                  </dd>
                </div>
              ))}
            </dl>
            <p className="text-xs text-slate-400">
              Campos omitidos usarão os padrões da monday. Não serão enviados anexos, comentários
              nem alterações em cards existentes.
            </p>
            <details>
              <summary className="cursor-pointer text-sm">Payload completo da criação</summary>
              <pre className="text-xs whitespace-pre-wrap break-words">
                {JSON.stringify(review.draft, null, 2)}
              </pre>
            </details>
            <label className="flex gap-2 text-sm">
              <input
                type="checkbox"
                checked={acknowledged}
                onChange={(event) => setAcknowledged(event.target.checked)}
                disabled={busy}
              />
              Conferi os dados e autorizo {mode === 'demo' ? 'a simulação' : 'a criação na monday'}.
            </label>
            <div className="flex justify-end gap-3">
              <button
                disabled={busy || sendAttempted}
                onClick={() => {
                  setReview(null);
                  setError('');
                }}
                className="px-4 py-2"
              >
                Voltar e editar
              </button>
              <button
                disabled={busy || !acknowledged || sendAttempted}
                onClick={() => void confirm()}
                className="rounded-lg bg-indigo-600 px-4 py-2 disabled:opacity-40"
              >
                {busy ? 'Enviando…' : mode === 'demo' ? 'Confirmar simulação' : 'Confirmar e criar'}
              </button>
            </div>
            <button disabled={busy} onClick={onClose} className="text-sm px-4 py-2">
              Fechar revisão
            </button>
          </>
        ) : (
          <>
            {sourceBug && (
              <p className="text-xs text-slate-400">
                Origem: card local “{sourceBug.title}”. Selecione os campos que deseja enviar;
                nenhum mapeamento é aplicado silenciosamente.
              </p>
            )}
            <label className="block text-sm">
              Título *
              <input
                aria-label="Título do card monday"
                value={name}
                maxLength={1024}
                onChange={(event) => setName(event.target.value)}
                className={control}
              />
            </label>
            <label className="block text-sm">
              Grupo *
              <select
                aria-label="Grupo do card monday"
                value={groupId}
                onChange={(event) => setGroupId(event.target.value)}
                className={control}
              >
                <option value="">Selecione um grupo</option>
                {board.groups.map((group) => (
                  <option key={group.id} value={group.id}>
                    {group.title}
                  </option>
                ))}
              </select>
            </label>
            <div className="grid sm:grid-cols-2 gap-4">
              {writable.map((column) => {
                const labels = columnLabels(column);
                const related = new Map<string, string>();
                for (const item of items) {
                  for (const link of item.column_values.find((value) => value.id === column.id)
                    ?.linked_items ?? [])
                    related.set(link.id, link.name);
                }
                return (
                  <label key={column.id} className="block text-sm">
                    {column.title}
                    <span className="block text-xs text-slate-500">
                      {column.id} · {column.type}
                    </span>
                    {column.type === 'status' || column.type === 'dropdown' ? (
                      <select
                        aria-label={`Monday ${column.title}`}
                        value={fields[column.id] ?? ''}
                        onChange={(event) => setField(column.id, event.target.value)}
                        className={control}
                      >
                        <option value="">Não enviar</option>
                        {labels.map((label) => (
                          <option key={label} value={label}>
                            {label}
                          </option>
                        ))}
                      </select>
                    ) : column.type === 'board_relation' ? (
                      <select
                        aria-label={`Monday ${column.title}`}
                        value={fields[column.id] ?? ''}
                        onChange={(event) => setField(column.id, event.target.value)}
                        className={control}
                      >
                        <option value="">Não vincular</option>
                        {[...related].map(([id, title]) => (
                          <option key={id} value={id}>
                            {title} · {id}
                          </option>
                        ))}
                      </select>
                    ) : column.type === 'long_text' ? (
                      <textarea
                        aria-label={`Monday ${column.title}`}
                        value={fields[column.id] ?? ''}
                        onChange={(event) => setField(column.id, event.target.value)}
                        rows={3}
                        className={control}
                      />
                    ) : (
                      <input
                        aria-label={`Monday ${column.title}`}
                        type={
                          column.type === 'numbers'
                            ? 'number'
                            : column.type === 'date'
                              ? 'date'
                              : 'text'
                        }
                        step="any"
                        value={fields[column.id] ?? ''}
                        placeholder={
                          column.type === 'people'
                            ? 'IDs de usuários, separados por vírgula'
                            : 'Opcional'
                        }
                        onChange={(event) => setField(column.id, event.target.value)}
                        className={control}
                      />
                    )}
                  </label>
                );
              })}
            </div>
            <p className="text-xs text-slate-400">
              Épicos/stories disponíveis são os vínculos encontrados nos cards carregados do CP.
              Campos calculados e tipos ainda não suportados não são enviados.
            </p>
            <div className="flex justify-end gap-3">
              <button disabled={busy} onClick={onClose} className="px-4 py-2">
                Cancelar
              </button>
              <button
                disabled={busy}
                onClick={() => void prepare()}
                className="rounded-lg bg-indigo-600 px-4 py-2 disabled:opacity-40"
              >
                {busy ? 'Preparando…' : 'Revisar envio'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
