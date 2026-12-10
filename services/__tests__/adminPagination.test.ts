import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockRpc = vi.fn();
const mockFrom = vi.fn();

vi.mock('../supabaseClient', () => ({
    supabase: {
        auth: { getUser: vi.fn() },
        rpc: (...args: unknown[]) => mockRpc(...args),
        from: (...args: unknown[]) => mockFrom(...args),
        storage: {
            from: () => ({ createSignedUrl: vi.fn() })
        }
    }
}));

import { adminLicenseService } from '../adminLicenseService';
import { ticketService } from '../ticketService';

describe('admin server-side pagination contracts', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('adminLicenseService.getLicensesPage envia p_limit e p_offset e lê total_count', async () => {
        mockRpc.mockResolvedValue({
            data: [
                {
                    id: 'lic-1',
                    user_email: 'escola@horium.com',
                    payment_date: '2026-12-01',
                    classes_amount: 10,
                    value_paid: 250,
                    payment_method: 'PIX',
                    payment_status: 'Aguardando',
                    valid_until: null,
                    receipt_url: 'user/rec.png',
                    created_at: '2026-12-01T12:00:00Z',
                    schedule_id: 'sched-1',
                    schedule_name: 'Integral',
                    total_count: 135
                }
            ],
            error: null
        });

        const page = await adminLicenseService.getLicensesPage(25, 50);

        expect(mockRpc).toHaveBeenCalledWith('get_admin_licenses', {
            p_limit: 25,
            p_offset: 50
        });
        expect(page.total).toBe(135);
        expect(page.items).toHaveLength(1);
        expect(page.items[0].user_email).toBe('escola@horium.com');
        expect(page.items[0].schedule_name).toBe('Integral');
    });

    it('ticketService.getTicketsPage envia p_limit e p_offset e lê total_count', async () => {
        mockRpc.mockResolvedValue({
            data: [
                {
                    id: 'tic-1',
                    user_id: 'u-1',
                    user_email: 'suporte@horium.com',
                    subject: 'Dúvida na grade',
                    description: 'Detalhes',
                    image_url: null,
                    status: 'aberto',
                    created_at: '2026-12-01T12:00:00Z',
                    total_count: 82
                }
            ],
            error: null
        });

        const page = await ticketService.getTicketsPage(20, 40);

        expect(mockRpc).toHaveBeenCalledWith('get_admin_tickets', {
            p_limit: 20,
            p_offset: 40
        });
        expect(page.total).toBe(82);
        expect(page.items).toHaveLength(1);
        expect(page.items[0].subject).toBe('Dúvida na grade');
    });

    it('ticketService.getTicketsPage não consulta tabela direta se a RPC recusar acesso', async () => {
        mockRpc.mockResolvedValue({
            data: null,
            error: { message: 'Acesso negado. Apenas administradores podem acessar esta função.', code: 'P0001' }
        });

        await expect(ticketService.getTicketsPage(50, 0)).rejects.toMatchObject({
            message: 'Acesso negado. Apenas administradores podem acessar esta função.'
        });
        expect(mockFrom).not.toHaveBeenCalled();
    });
});
