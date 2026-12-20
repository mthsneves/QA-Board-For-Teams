import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime } from '../../db/database';
import {
  CP_BOARD_ID,
  MondayBoard,
  MondayConnection,
  MondayDraft,
  MondayItem,
  MondayMode,
  MondayReview,
  validateDraft,
} from './models';

// Dados fictícios: este modo nunca faz chamadas de rede ou grava vínculos externos.
const DEMO_BOARD: MondayBoard = {
  id: CP_BOARD_ID,
  name: 'Tarefas - CP (demonstração)',
  groups: [{ id: 'demo-core', title: 'Core Plataforma' }],
  columns: [
    { id: 'code', title: 'Código', type: 'item_id', settings_str: '{}' },
    {
      id: 'type',
      title: 'Tipo',
      type: 'status',
      settings_str: '{"labels":{"0":"Bug","1":"Task","2":"Story","3":"Epic"}}',
    },
    {
      id: 'status',
      title: 'Status',
      type: 'status',
      settings_str:
        '{"labels":{"0":"Não iniciado","1":"Em andamento","2":"Em validação","3":"Feito"}}',
    },
    {
      id: 'priority',
      title: 'Prioridade',
      type: 'status',
      settings_str: '{"labels":{"0":"Alta","1":"Média","2":"Baixa"}}',
    },
    { id: 'people', title: 'Responsáveis', type: 'people', settings_str: '{}' },
    { id: 'sprint', title: 'Sprint', type: 'text', settings_str: '{}' },
    { id: 'epic', title: 'Épico', type: 'board_relation', settings_str: '{}' },
    { id: 'story', title: 'Story', type: 'board_relation', settings_str: '{}' },
    { id: 'description', title: 'Descrição', type: 'long_text', settings_str: '{}' },
    { id: 'points', title: 'Story Points', type: 'numbers', settings_str: '{}' },
  ],
};

const DEMO_ITEMS: MondayItem[] = [
  {
    id: 'demo-bug',
    name: '[DEMO] Falha ao salvar configuração',
    url: '',
    group: DEMO_BOARD.groups[0],
    column_values: [
      { id: 'code', text: 'DEMO-101', type: 'item_id' },
      { id: 'type', text: 'Bug', type: 'status' },
      { id: 'status', text: 'Em validação', type: 'status' },
      { id: 'priority', text: 'Alta', type: 'status' },
      { id: 'people', text: 'Pessoa de QA (fictícia)', type: 'people' },
      { id: 'sprint', text: 'Sprint de demonstração', type: 'text' },
      {
        id: 'epic',
        text: null,
        type: 'board_relation',
        linked_items: [{ id: 'demo-epic', name: '[DEMO] Qualidade da plataforma' }],
      },
      {
        id: 'story',
        text: null,
        type: 'board_relation',
        linked_items: [{ id: 'demo-story', name: '[DEMO] Editar configurações' }],
      },
    ],
  },
  {
    id: 'demo-story',
    name: '[DEMO] Editar configurações',
    url: '',
    group: DEMO_BOARD.groups[0],
    column_values: [{ id: 'type', text: 'Story', type: 'status' }],
  },
  {
    id: 'demo-epic',
    name: '[DEMO] Qualidade da plataforma',
    url: '',
    group: DEMO_BOARD.groups[0],
    column_values: [{ id: 'type', text: 'Epic', type: 'status' }],
  },
];

let demoConnected = false;
const reviews = new Map<string, MondayReview>();
const results = new Map<string, MondayItem>();
let sequence = 0;

function requireDesktop(): void {
  if (!isTauriRuntime()) {
    throw new Error('A conexão real MCP/OAuth está disponível somente no aplicativo desktop.');
  }
}

export async function mondayStatus(mode: MondayMode): Promise<MondayConnection> {
  if (mode === 'demo') return { connected: demoConnected, connecting: false };
  requireDesktop();
  return invoke('monday_mcp_status');
}

export async function connectMonday(mode: MondayMode): Promise<void> {
  if (mode === 'demo') {
    demoConnected = true;
    return;
  }
  requireDesktop();
  await invoke('monday_mcp_connect');
}

export async function disconnectMonday(mode: MondayMode): Promise<void> {
  if (mode === 'demo') {
    demoConnected = false;
    reviews.clear();
    results.clear();
    return;
  }
  requireDesktop();
  await invoke('monday_mcp_disconnect');
}

export async function getMondayBoard(mode: MondayMode): Promise<MondayBoard> {
  if (!(await mondayStatus(mode)).connected) throw new Error('Conecte à monday para continuar.');
  if (mode === 'demo') return structuredClone(DEMO_BOARD);
  return invoke('monday_mcp_board');
}

export async function getMondayItems(
  mode: MondayMode,
  cursor: string | null = null,
): Promise<{ items: MondayItem[]; cursor: string | null }> {
  if (!(await mondayStatus(mode)).connected) throw new Error('Conecte à monday para continuar.');
  if (mode === 'demo') return { items: structuredClone(DEMO_ITEMS), cursor: null };
  return invoke('monday_mcp_items', { cursor });
}

export async function prepareMondayReview(
  mode: MondayMode,
  draft: MondayDraft,
  board: MondayBoard,
): Promise<MondayReview> {
  validateDraft(draft, board);
  if (!(await mondayStatus(mode)).connected) throw new Error('Reconecte antes de revisar o envio.');
  if (mode === 'live') return invoke('monday_mcp_prepare', { draft });
  const review = { review_id: `demo-review-${++sequence}`, draft: structuredClone(draft) };
  reviews.set(review.review_id, structuredClone(review));
  return review;
}

export async function confirmMondayReview(mode: MondayMode, reviewId: string): Promise<MondayItem> {
  if (!(await mondayStatus(mode)).connected)
    throw new Error('Reconecte antes de confirmar o envio.');
  if (mode === 'live') return invoke('monday_mcp_confirm', { reviewId });
  const review = reviews.get(reviewId);
  if (!review) throw new Error('Revisão não encontrada. Revise o card novamente.');
  const existing = results.get(reviewId);
  if (existing) return structuredClone(existing);
  const item: MondayItem = {
    id: `demo-created-${++sequence}`,
    name: review.draft.item_name,
    url: '',
    group: DEMO_BOARD.groups.find((group) => group.id === review.draft.group_id) ?? null,
    column_values: [],
  };
  results.set(reviewId, item);
  return structuredClone(item);
}
