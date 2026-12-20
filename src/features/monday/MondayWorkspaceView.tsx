import { useEffect, useState } from 'react';
import { BugCard, ThemeMode } from '../../types/models';
import { listBugs } from '../../db/database';
import {
  connectMonday,
  disconnectMonday,
  getMondayBoard,
  getMondayItems,
  mondayStatus,
} from './mondayClient';
import { itemColumnText, MondayBoard, MondayItem, MondayMode } from './models';
import { MondayCreateModal } from './MondayCreateModal';

export function MondayWorkspaceView({ theme }: { theme: ThemeMode }) {
  const [mode, setMode] = useState<MondayMode>('demo');
  const [connected, setConnected] = useState(false);
  const [board, setBoard] = useState<MondayBoard | null>(null);
  const [items, setItems] = useState<MondayItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [localBugs, setLocalBugs] = useState<BugCard[]>([]);
  const [sourceId, setSourceId] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    void listBugs()
      .then((bugs) => {
        if (active) setLocalBugs(bugs.filter((bug) => !bug.external_provider));
      })
      .catch(() => {
        /* A origem local é opcional para criar um card novo. */
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    void mondayStatus(mode)
      .then((status) => {
        if (active) setConnected(status.connected);
      })
      .catch((cause) => {
        if (active) setError(String(cause instanceof Error ? cause.message : cause));
      });
    return () => {
      active = false;
    };
  }, [mode]);

  const load = async (next = false) => {
    setBusy(true);
    setError('');
    try {
      const [metadata, page] = await Promise.all([
        board && next ? Promise.resolve(board) : getMondayBoard(mode),
        getMondayItems(mode, next ? cursor : null),
      ]);
      setBoard(metadata);
      setItems((previous) =>
        next
          ? [...new Map([...previous, ...page.items].map((item) => [item.id, item])).values()]
          : page.items,
      );
      setCursor(page.cursor);
    } catch (cause) {
      setError(String(cause instanceof Error ? cause.message : cause));
    } finally {
      setBusy(false);
    }
  };

  const connect = async () => {
    setBusy(true);
    setError('');
    try {
      await connectMonday(mode);
      setConnected(true);
      const [metadata, page] = await Promise.all([getMondayBoard(mode), getMondayItems(mode)]);
      setBoard(metadata);
      setItems(page.items);
      setCursor(page.cursor);
    } catch (cause) {
      setError(String(cause instanceof Error ? cause.message : cause));
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    try {
      await disconnectMonday(mode);
      setConnected(false);
      setBoard(null);
      setItems([]);
      setCursor(null);
    } catch (cause) {
      setError(String(cause instanceof Error ? cause.message : cause));
    }
  };

  const filtered = items.filter((item) =>
    `${item.name} ${item.id} ${board?.columns.map((column) => itemColumnText(item, column.id)).join(' ')}`
      .toLowerCase()
      .includes(search.toLowerCase()),
  );
  return (
    <section className={`space-y-4 ${theme === 'light' ? 'text-slate-900' : 'text-slate-100'}`}>
      <div className="flex flex-wrap justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold">Monday · Board CP</h2>
          <p className="text-xs text-slate-500">
            Cards, épicos e stories · MCP oficial · atualização manual
          </p>
        </div>
        <select
          aria-label="Modo da integração monday"
          value={mode}
          disabled={busy || createOpen}
          onChange={(event) => {
            setMode(event.target.value as MondayMode);
            setConnected(false);
            setBoard(null);
            setItems([]);
            setError('');
            setNotice('');
            setCursor(null);
            setSourceId('');
          }}
          className="rounded-lg border border-slate-500/40 bg-transparent px-3 py-2 text-sm"
        >
          <option value="demo">Demonstração — sem rede</option>
          <option value="live">Conexão real — OAuth da monday</option>
        </select>
      </div>
      <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm space-y-2">
        <p>
          {mode === 'demo'
            ? 'Dados fictícios. Nenhuma ação desta tela altera sua conta monday.'
            : 'A conexão abre a monday no navegador, onde você pode usar o SSO Microsoft da empresa. A aprovação deste novo cliente MCP pode ser necessária.'}
        </p>
        <p className="text-xs">
          Tokens não são persistidos: ao reiniciar o QA Board, conecte novamente. O aplicativo não
          força senha/MFA na Microsoft e não reutiliza a sessão do Quantum. Leituras também consomem
          a cota da API existente.
        </p>
      </div>
      {error && (
        <p role="alert" className="rounded-lg border border-rose-500/30 p-3 text-sm text-rose-500">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-sm text-emerald-500">
          {notice}
        </p>
      )}
      <div className="flex flex-wrap gap-2 items-center">
        <button
          disabled={busy}
          onClick={() => void connect()}
          className="rounded-lg bg-indigo-600 px-4 py-2 text-sm text-white disabled:opacity-40"
        >
          {busy
            ? 'Aguarde…'
            : mode === 'demo'
              ? 'Conectar demonstração'
              : 'Entrar na monday (SSO da empresa)'}
        </button>
        {connected && (
          <>
            <button
              disabled={busy || createOpen}
              onClick={() => void disconnect()}
              className="px-3 py-2 text-sm"
            >
              Desconectar
            </button>
            <button
              disabled={busy}
              onClick={() => void load()}
              className="px-3 py-2 text-sm border border-slate-500/40 rounded-lg"
            >
              Atualizar cards
            </button>
          </>
        )}
        {board && (
          <>
            <select
              aria-label="Origem local do card monday"
              value={sourceId}
              disabled={busy || createOpen}
              onChange={(event) => setSourceId(event.target.value)}
              className="rounded-lg bg-transparent border border-slate-500/40 p-2 max-w-64 text-sm"
            >
              <option value="">Novo card de qualquer tipo</option>
              {localBugs.map((bug) => (
                <option value={bug.id} key={bug.id}>
                  {bug.title}
                </option>
              ))}
            </select>
            <button
              disabled={busy}
              onClick={() => setCreateOpen(true)}
              className="rounded-lg bg-emerald-600 px-4 py-2 text-sm text-white"
            >
              Criar card na monday
            </button>
          </>
        )}
      </div>
      {board && (
        <>
          <div className="flex gap-3 items-center">
            <h3 className="font-semibold text-sm">
              {board.name} · {items.length} cards carregados
            </h3>
            <input
              aria-label="Buscar cards monday"
              placeholder="Buscar código, tipo, épico ou story…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className="flex-1 border border-slate-500/40 rounded-lg bg-transparent px-3 py-2 text-sm"
            />
          </div>
          <div className="overflow-x-auto border border-slate-500/30 rounded-xl">
            <table className="min-w-full text-xs">
              <thead>
                <tr className="text-left bg-slate-500/10">
                  <th className="p-3">Card</th>
                  <th className="p-3">Grupo</th>
                  {board.columns.map((column) => (
                    <th className="p-3 whitespace-nowrap" key={column.id}>
                      {column.title}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filtered.map((item) => (
                  <tr key={item.id} className="border-t border-slate-500/20">
                    <td className="p-3 min-w-64">
                      <span className="font-semibold">{item.name}</span>
                      <span className="block text-slate-500">ID {item.id}</span>
                      {/^https:\/\/[^/]+\.monday\.com\//.test(item.url) && (
                        <a
                          href={item.url}
                          target="_blank"
                          rel="noreferrer"
                          className="text-indigo-400 underline"
                        >
                          Abrir na monday
                        </a>
                      )}
                    </td>
                    <td className="p-3">{item.group?.title || '—'}</td>
                    {board.columns.map((column) => (
                      <td className="p-3 min-w-32 max-w-80 whitespace-pre-wrap" key={column.id}>
                        {itemColumnText(item, column.id)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {cursor && (
            <button
              disabled={busy}
              onClick={() => void load(true)}
              className="rounded-lg border border-slate-500/40 px-4 py-2 text-sm"
            >
              Carregar mais cards
            </button>
          )}
          {!filtered.length && <p className="text-sm text-slate-500">Nenhum card encontrado.</p>}
        </>
      )}
      {createOpen && board && (
        <>
          <MondayCreateModal
            key={`${mode}-${sourceId}`}
            board={board}
            items={items}
            mode={mode}
            sourceBug={localBugs.find((bug) => bug.id === sourceId)}
            onClose={() => {
              setCreateOpen(false);
              setSourceId('');
            }}
            onCreated={(item) => {
              if (mode === 'live' && sourceId)
                setLocalBugs((previous) => previous.filter((bug) => bug.id !== sourceId));
              setNotice(
                `${mode === 'demo' ? 'Simulação concluída; nada enviado' : 'Card criado na monday'}. ID: ${item.id}. Atualize os cards para consultar.`,
              );
            }}
          />
        </>
      )}
    </section>
  );
}
