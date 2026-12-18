import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MondayWorkspaceView } from './MondayWorkspaceView';
import { columnLabels, CP_BOARD_ID, itemColumnText, validateDraft } from './models';
import {
  confirmMondayReview,
  connectMonday,
  disconnectMonday,
  getMondayBoard,
  getMondayItems,
  prepareMondayReview,
} from './mondayClient';
import * as mondayClient from './mondayClient';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

beforeEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  await disconnectMonday('demo');
  invoke.mockReset();
});

describe('Monday CP · MCP e revisão', () => {
  it('bloqueia nova tentativa e edição após erro de envio inconclusivo', async () => {
    const send = vi
      .spyOn(mondayClient, 'confirmMondayReview')
      .mockRejectedValue(new Error('Resultado inconclusivo. Consulte o CP.'));
    render(<MondayWorkspaceView theme="dark" />);
    fireEvent.click(screen.getByRole('button', { name: 'Conectar demonstração' }));
    await screen.findByText('[DEMO] Falha ao salvar configuração');
    fireEvent.click(screen.getByRole('button', { name: 'Criar card na monday' }));
    fireEvent.change(screen.getByLabelText('Título do card monday'), { target: { value: 'Task' } });
    fireEvent.change(screen.getByLabelText('Grupo do card monday'), {
      target: { value: 'demo-core' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Revisar envio' }));
    const confirm = await screen.findByRole('button', { name: 'Confirmar simulação' });
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(confirm);
    await screen.findByRole('alert');
    expect(confirm).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Voltar e editar' })).toBeDisabled();
    fireEvent.click(confirm);
    expect(send).toHaveBeenCalledTimes(1);
    expect(invoke).not.toHaveBeenCalled();
  });
  it('mantém demonstração isolada, inclusive após confirmar uma criação', async () => {
    await connectMonday('demo');
    const board = await getMondayBoard('demo');
    const { items } = await getMondayItems('demo');
    expect(itemColumnText(items[0], 'epic')).toBe('[DEMO] Qualidade da plataforma');
    expect(itemColumnText(items[0], 'story')).toBe('[DEMO] Editar configurações');
    const draft = {
      board_id: CP_BOARD_ID,
      group_id: board.groups[0].id,
      item_name: 'Task local',
      column_values: { type: { label: 'Task' } },
    };
    const review = await prepareMondayReview('demo', draft, board);
    draft.item_name = 'Alteração posterior';
    const result = await confirmMondayReview('demo', review.review_id);
    expect(result.name).toBe('Task local');
    expect((await confirmMondayReview('demo', review.review_id)).id).toBe(result.id);
    expect(result.url).toBe('');
    expect(invoke).not.toHaveBeenCalled();
  });

  it('rejeita outro board, grupo inválido e confirmação sem revisão', async () => {
    await connectMonday('demo');
    const board = await getMondayBoard('demo');
    const draft = {
      board_id: 'outro',
      group_id: board.groups[0].id,
      item_name: 'Task',
      column_values: {},
    };
    expect(() => validateDraft(draft, board)).toThrow(/somente no board CP/);
    expect(() =>
      validateDraft({ ...draft, board_id: CP_BOARD_ID, group_id: 'inexistente' }, board),
    ).toThrow(/grupo/);
    await expect(confirmMondayReview('demo', 'inexistente')).rejects.toThrow(
      /Revisão não encontrada/,
    );
    expect(invoke).not.toHaveBeenCalled();
  });

  it('exige reconexão após desconectar e não simula OAuth real no navegador', async () => {
    await connectMonday('demo');
    const board = await getMondayBoard('demo');
    const review = await prepareMondayReview(
      'demo',
      { board_id: CP_BOARD_ID, group_id: board.groups[0].id, item_name: 'Task', column_values: {} },
      board,
    );
    await disconnectMonday('demo');
    await expect(confirmMondayReview('demo', review.review_id)).rejects.toThrow(/Reconecte/);
    await expect(connectMonday('live')).rejects.toThrow(/somente no aplicativo desktop/);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('interpreta labels sem inventar opções de tipo ou status', () => {
    const column = {
      id: 'status',
      title: 'Tipo',
      type: 'status',
      settings_str: '{"labels":{"0":"Bug","1":"Task"}}',
    };
    expect(columnLabels(column)).toEqual(['Bug', 'Task']);
    expect(columnLabels({ ...column, settings_str: 'inválido' })).toEqual([]);
  });

  it('mostra épicos/stories e só cria após revisão e aceite explícito', async () => {
    render(<MondayWorkspaceView theme="dark" />);
    fireEvent.click(screen.getByRole('button', { name: 'Conectar demonstração' }));
    expect(await screen.findByText('[DEMO] Falha ao salvar configuração')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Épico' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Story' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Criar card na monday' }));
    const dialog = screen.getByRole('dialog', { name: 'Criar card na monday' });
    fireEvent.change(within(dialog).getByLabelText('Título do card monday'), {
      target: { value: 'Minha task' },
    });
    fireEvent.change(within(dialog).getByLabelText('Grupo do card monday'), {
      target: { value: 'demo-core' },
    });
    fireEvent.change(within(dialog).getByLabelText('Monday Tipo'), { target: { value: 'Task' } });
    fireEvent.change(within(dialog).getByLabelText('Monday Épico'), {
      target: { value: 'demo-epic' },
    });
    expect(
      within(dialog).queryByRole('button', { name: 'Confirmar simulação' }),
    ).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Revisar envio' }));
    const confirm = await within(dialog).findByRole('button', { name: 'Confirmar simulação' });
    expect(confirm).toBeDisabled();
    expect(within(dialog).getByText('Payload completo da criação')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('checkbox'));
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(within(dialog).getByRole('status')).toHaveTextContent('Card simulado: Minha task'),
    );
    expect(invoke).not.toHaveBeenCalled();
  });

  it('voltar para editar invalida a revisão anterior', async () => {
    render(<MondayWorkspaceView theme="light" />);
    fireEvent.click(screen.getByRole('button', { name: 'Conectar demonstração' }));
    await screen.findByText('[DEMO] Falha ao salvar configuração');
    fireEvent.click(screen.getByRole('button', { name: 'Criar card na monday' }));
    fireEvent.change(screen.getByLabelText('Título do card monday'), {
      target: { value: 'Antes' },
    });
    fireEvent.change(screen.getByLabelText('Grupo do card monday'), {
      target: { value: 'demo-core' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Revisar envio' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Voltar e editar' }));
    fireEvent.change(screen.getByLabelText('Título do card monday'), {
      target: { value: 'Depois' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Revisar envio' }));
    expect(await screen.findByText('Depois')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Confirmar simulação' })).toBeDisabled();
  });
});
