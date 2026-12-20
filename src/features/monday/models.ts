export const CP_BOARD_ID = '18390643844';
export type MondayMode = 'demo' | 'live';

export interface MondayColumn {
  id: string;
  title: string;
  type: string;
  settings_str: string;
}

export interface MondayBoard {
  id: string;
  name: string;
  groups: Array<{ id: string; title: string }>;
  columns: MondayColumn[];
}

export interface MondayItem {
  id: string;
  name: string;
  url: string;
  group: { id: string; title: string } | null;
  column_values: Array<{
    id: string;
    text: string | null;
    type: string;
    linked_items?: Array<{ id: string; name: string }>;
  }>;
}

export interface MondayDraft {
  board_id: string;
  group_id: string;
  item_name: string;
  column_values: Record<string, unknown>;
}

export interface MondayReview {
  review_id: string;
  draft: MondayDraft;
}

export interface MondayConnection {
  connected: boolean;
  connecting: boolean;
}

export function columnLabels(column: MondayColumn): string[] {
  try {
    const settings = JSON.parse(column.settings_str);
    const labels: unknown[] = Array.isArray(settings.labels)
      ? settings.labels.map((label: { name?: string }) => label.name)
      : Object.values(settings.labels ?? {});
    return labels.filter((label): label is string => typeof label === 'string' && !!label);
  } catch {
    return [];
  }
}

export function itemColumnText(item: MondayItem, columnId: string): string {
  const value = item.column_values.find((column) => column.id === columnId);
  return value?.linked_items?.map((linked) => linked.name).join(', ') || value?.text || '—';
}

export function validateDraft(draft: MondayDraft, board: MondayBoard): void {
  if (draft.board_id !== CP_BOARD_ID || board.id !== CP_BOARD_ID) {
    throw new Error('Criação permitida somente no board CP.');
  }
  if (!draft.item_name.trim() || draft.item_name.length > 1024) {
    throw new Error('Informe um título com até 1024 caracteres.');
  }
  if (!board.groups.some((group) => group.id === draft.group_id)) {
    throw new Error('Selecione um grupo do CP.');
  }
}
