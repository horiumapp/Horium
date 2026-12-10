import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SetupData, FixedLesson } from '../../types';

// Mock Supabase client
const mockGetUser = vi.fn();
const mockRpc = vi.fn();
const mockFrom = vi.fn();

vi.mock('../supabaseClient', () => ({
    supabase: {
        auth: {
            getUser: () => mockGetUser()
        },
        rpc: (...args: any[]) => mockRpc(...args),
        from: (...args: any[]) => mockFrom(...args)
    }
}));

import { scheduleService, ensureScheduleSlots } from '../scheduleService';

describe('scheduleService - ensureScheduleSlots', () => {
    it('deve inicializar estrutura de slots quando o schedule for vazio', () => {
        const input: SetupData = {
            institution: { name: 'Escola Modelo', shift: 'MATUTINO', year: '2026', additionalInfo: '' },
            classes: [],
            subjects: [],
            teachers: [],
            schedule: [],
            groupingOptions: {
                minimizeMovement: false,
                clusterLessons: true,
                distributionType: 'consecutive',
                doubleLessons: 'allowed',
                maxWindows: 0,
                syncLunch: true
            },
            fixedLessons: []
        };

        const result = ensureScheduleSlots(input);

        expect(result.schedule).toBeDefined();
        expect(result.schedule.length).toBeGreaterThan(0);
        expect(result.schedule[0].slots.length).toBe(6); // 5 aulas + 1 intervalo
        expect(result.schedule[0].slots.some(s => s.type === 'INTERVALO')).toBe(true);
    });

    it('deve preservar slots existentes caso já estejam configurados', () => {
        const customSlots = [
            { id: '1', name: '1ª Aula', start: '07:00', end: '07:50', type: 'AULA' as const },
            { id: '2', name: '2ª Aula', start: '07:50', end: '08:40', type: 'AULA' as const }
        ];

        const input: SetupData = {
            institution: { name: 'Escola Teste', shift: 'MATUTINO', year: '2026', additionalInfo: '' },
            classes: [],
            subjects: [],
            teachers: [],
            schedule: [{ day: 'Segunda', slots: customSlots }],
            groupingOptions: {
                minimizeMovement: false,
                clusterLessons: true,
                distributionType: 'consecutive',
                doubleLessons: 'allowed',
                maxWindows: 0,
                syncLunch: true
            },
            fixedLessons: []
        };

        const result = ensureScheduleSlots(input);
        expect(result.schedule[0].slots.length).toBe(2);
        expect(result.schedule[0].slots[0].start).toBe('07:00');
    });
});

describe('scheduleService - Paywall e Segregação de fixedLessons', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockGetUser.mockResolvedValue({
            data: { user: { id: 'test-user-id' } },
            error: null
        });
        mockRpc.mockImplementation((rpcName: string) => {
            if (rpcName === 'is_current_user_admin') {
                return Promise.resolve({ data: false, error: null });
            }
            return Promise.resolve({ data: null, error: null });
        });
    });

    it('saveSchedule: deve manter fixedLessons na memória do cliente mesmo após o banco remover do campo data', async () => {
        const mockLessons: FixedLesson[] = [
            { classId: 'c1', subjectId: 's1', teacherId: 't1', day: 'Segunda', slotIndex: 0 }
        ];

        const inputData: SetupData = {
            institution: { name: 'Escola Central', shift: 'MATUTINO', year: '2026', additionalInfo: '' },
            classes: [],
            subjects: [],
            teachers: [],
            schedule: [],
            groupingOptions: {
                minimizeMovement: false,
                clusterLessons: true,
                distributionType: 'consecutive',
                doubleLessons: 'allowed',
                maxWindows: 0,
                syncLunch: true
            },
            fixedLessons: mockLessons
        };

        // Simula o retorno do banco onde o trigger removeu fixedLessons de schedules.data
        const mockDbData = {
            id: 'generated-schedule-uuid',
            user_id: 'test-user-id',
            created_at: new Date().toISOString(),
            data: {
                institution: { name: 'Escola Central', shift: 'MATUTINO', year: '2026' }
                // fixedLessons não retornado pelo banco (sanitizado pelo trigger)
            }
        };

        const mockInsertChain = {
            select: vi.fn().mockReturnThis(),
            single: vi.fn().mockResolvedValue({ data: mockDbData, error: null })
        };

        mockFrom.mockImplementation((table: string) => {
            if (table === 'schedules') {
                return {
                    insert: vi.fn().mockReturnValue(mockInsertChain)
                };
            }
            return {};
        });

        const result = await scheduleService.saveSchedule(inputData);

        expect(result.id).toBe('generated-schedule-uuid');
        // O cliente em memória preserva as fixedLessons geradas para visualização na etapa 8
        expect(result.fixedLessons).toEqual(mockLessons);
    });

    it('saveSchedule: persiste a logo da instituição no JSON enviado ao banco', async () => {
        const inputData: SetupData = {
            id: '11111111-1111-1111-1111-111111111111',
            version: 1,
            institution: {
                name: 'CETI',
                shift: 'Integral',
                year: '2026',
                additionalInfo: '',
                logo: 'data:image/webp;base64,logo-da-escola'
            },
            classes: [],
            subjects: [],
            teachers: [],
            schedule: [{ day: 'Segunda', slots: [{ id: '1', type: 'AULA', start: '07:00', end: '07:50' }] }],
            groupingOptions: {
                minimizeMovement: false,
                clusterLessons: true,
                distributionType: 'consecutive',
                doubleLessons: 'allowed',
                maxWindows: 0,
                syncLunch: true
            },
            fixedLessons: []
        };

        const update = vi.fn().mockReturnThis();
        const eq = vi.fn().mockReturnThis();
        const is = vi.fn().mockReturnThis();
        const select = vi.fn().mockReturnThis();
        const single = vi.fn().mockResolvedValue({
            data: { data: { institution: inputData.institution }, version: 1 },
            error: null
        });
        const maybeSingle = vi.fn().mockResolvedValue({
            data: {
                id: inputData.id,
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
                version: 2,
                data: { institution: inputData.institution }
            },
            error: null
        });

        mockFrom.mockImplementation((table: string) => {
            if (table === 'schedules') {
                return { update, eq, is, select, single, maybeSingle };
            }
            return {};
        });

        const result = await scheduleService.saveSchedule(inputData);

        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            version: 2,
            data: expect.objectContaining({
                institution: expect.objectContaining({
                    name: 'CETI',
                    logo: 'data:image/webp;base64,logo-da-escola'
                })
            })
        }));
        expect(result.institution.logo).toBe('data:image/webp;base64,logo-da-escola');
        expect(result.version).toBe(2);
    });

    it('saveSchedule: mantém a logo já gravada quando o cliente não reenvia o campo', async () => {
        const inputData: SetupData = {
            id: '22222222-2222-2222-2222-222222222222',
            version: 3,
            institution: {
                name: 'CETI',
                shift: 'Integral',
                year: '2026',
                additionalInfo: ''
            },
            classes: [],
            subjects: [],
            teachers: [],
            schedule: [{ day: 'Segunda', slots: [{ id: '1', type: 'AULA', start: '07:00', end: '07:50' }] }],
            groupingOptions: {
                minimizeMovement: false,
                clusterLessons: true,
                distributionType: 'consecutive',
                doubleLessons: 'allowed',
                maxWindows: 0,
                syncLunch: true
            },
            fixedLessons: []
        };

        const update = vi.fn().mockReturnThis();
        const eq = vi.fn().mockReturnThis();
        const is = vi.fn().mockReturnThis();
        const select = vi.fn().mockReturnThis();
        const single = vi.fn().mockResolvedValue({
            data: {
                version: 3,
                data: {
                    institution: { logo: 'data:image/webp;base64,logo-salva' }
                }
            },
            error: null
        });
        const maybeSingle = vi.fn().mockResolvedValue({
            data: {
                id: inputData.id,
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
                version: 4,
                data: {
                    institution: { name: 'CETI', logo: 'data:image/webp;base64,logo-salva' }
                }
            },
            error: null
        });

        mockFrom.mockImplementation((table: string) => {
            if (table === 'schedules') {
                return { update, eq, is, select, single, maybeSingle };
            }
            return {};
        });

        await scheduleService.saveSchedule(inputData);

        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            version: 4,
            data: expect.objectContaining({
                institution: expect.objectContaining({
                    logo: 'data:image/webp;base64,logo-salva'
                })
            })
        }));
    });

    it('saveSchedule: rejeita sobrescrita quando a versão no servidor diverge (OCC)', async () => {
        const inputData: SetupData = {
            id: '33333333-3333-3333-3333-333333333333',
            version: 1,
            institution: { name: 'CETI', shift: 'Integral', year: '2026', additionalInfo: '' },
            classes: [],
            subjects: [],
            teachers: [],
            schedule: [],
            groupingOptions: {
                minimizeMovement: false,
                clusterLessons: true,
                distributionType: 'consecutive',
                doubleLessons: 'allowed',
                maxWindows: 0,
                syncLunch: true
            },
            fixedLessons: []
        };

        const chain = {
            update: vi.fn().mockReturnThis(),
            eq: vi.fn().mockReturnThis(),
            is: vi.fn().mockReturnThis(),
            select: vi.fn().mockReturnThis(),
            single: vi.fn().mockResolvedValue({
                data: { version: 5, data: { institution: {} } },
                error: null
            }),
            maybeSingle: vi.fn()
        };

        mockFrom.mockImplementation((table: string) => table === 'schedules' ? chain : {});

        await expect(scheduleService.saveSchedule(inputData)).rejects.toThrow(/CONFLICT/);
        expect(chain.update).not.toHaveBeenCalled();
    });

    it('getScheduleSolution: deve invocar RPC get_schedule_solution para resgate seguro da grade', async () => {
        const mockSolution: FixedLesson[] = [
            { classId: 'c1', subjectId: 's1', teacherId: 't1', day: 'Segunda', slotIndex: 0 },
            { classId: 'c1', subjectId: 's2', teacherId: 't2', day: 'Segunda', slotIndex: 1 }
        ];

        mockRpc.mockResolvedValue({
            data: mockSolution,
            error: null
        });

        const solution = await scheduleService.getScheduleSolution('schedule-uuid-123');

        expect(mockRpc).toHaveBeenCalledWith('get_schedule_solution', {
            p_schedule_id: 'schedule-uuid-123'
        });
        expect(solution).toEqual(mockSolution);
    });

    it('getScheduleSolution: não lê schedules.data quando a RPC recusa a grade', async () => {
        mockRpc.mockResolvedValue({
            data: null,
            error: { message: 'Para visualizar as tabelas e exportar os resultados, é necessário possuir uma licença ativa para esta grade.' }
        });

        const solution = await scheduleService.getScheduleSolution('schedule-uuid-123');

        expect(solution).toEqual([]);
        expect(mockFrom).not.toHaveBeenCalled();
    });

    it('getSchedules: deve mascarar fixedLessons como vazio quando a grade não for licenciada', async () => {
        const rawSchedule = {
            id: 'unlicensed-id',
            user_id: 'test-user-id',
            is_licensed: false,
            created_at: '2026-09-01T12:00:00Z',
            data: {
                institution: { name: 'Escola Não Licenciada' },
                fixedLessons: [{ classId: 'leak', subjectId: 'leak', teacherId: 'leak', day: 'Segunda', slotIndex: 0 }]
            }
        };

        const mockSchedulesChain = {
            select: vi.fn().mockReturnThis(),
            eq: vi.fn().mockReturnThis(),
            is: vi.fn().mockReturnThis(),
            order: vi.fn().mockResolvedValue({ data: [rawSchedule], error: null })
        };

        const mockLicensesChain = {
            select: vi.fn().mockReturnThis(),
            eq: vi.fn().mockResolvedValue({ data: [], error: null })
        };

        mockFrom.mockImplementation((table: string) => {
            if (table === 'schedules') return mockSchedulesChain;
            if (table === 'licenses') return mockLicensesChain;
            return {};
        });

        const schedules = await scheduleService.getSchedules();

        expect(schedules.length).toBe(1);
        expect(schedules[0].isLicensed).toBe(false);
        // Garante que fixedLessons é mascarado para array vazio
        expect(schedules[0].fixedLessons).toEqual([]);
    });

    it('getSchedules: deve manter fixedLessons quando a grade possuir licença ativa aprovada', async () => {
        const approvedLessons: FixedLesson[] = [
            { classId: 'c1', subjectId: 's1', teacherId: 't1', day: 'Segunda', slotIndex: 0 }
        ];

        const rawSchedule = {
            id: 'licensed-id',
            user_id: 'test-user-id',
            is_licensed: true,
            created_at: '2026-09-01T12:00:00Z',
            data: {
                institution: { name: 'Escola Licenciada' },
                fixedLessons: approvedLessons
            }
        };

        const mockSchedulesChain = {
            select: vi.fn().mockReturnThis(),
            eq: vi.fn().mockReturnThis(),
            is: vi.fn().mockReturnThis(),
            order: vi.fn().mockResolvedValue({ data: [rawSchedule], error: null })
        };

        const mockLicensesChain = {
            select: vi.fn().mockReturnThis(),
            eq: vi.fn().mockResolvedValue({
                data: [{ schedule_id: 'licensed-id', payment_status: 'Aprovado', valid_until: '2030-01-01' }],
                error: null
            })
        };

        mockFrom.mockImplementation((table: string) => {
            if (table === 'schedules') return mockSchedulesChain;
            if (table === 'licenses') return mockLicensesChain;
            return {};
        });

        const schedules = await scheduleService.getSchedules();

        expect(schedules.length).toBe(1);
        expect(schedules[0].isLicensed).toBe(true);
        expect(schedules[0].licenseStatus).toBe('Aprovado');
        expect(schedules[0].fixedLessons).toEqual(approvedLessons);
    });

    it('getSchedules: licença legada (schedule_id nulo) só libera se o cupo de turmas cobrir a grade', async () => {
        const approvedLessons: FixedLesson[] = [
            { classId: 'c1', subjectId: 's1', teacherId: 't1', day: 'Segunda', slotIndex: 0 }
        ];

        const rawSchedule = {
            id: 'schedule-without-direct-id',
            user_id: 'test-user-id',
            is_licensed: false,
            created_at: '2026-10-02T12:00:00Z',
            data: {
                institution: { name: 'Centro Esperança' },
                classes: [{ id: 'c1', name: '8A' }],
                fixedLessons: approvedLessons
            }
        };

        const mockSchedulesChain = {
            select: vi.fn().mockReturnThis(),
            eq: vi.fn().mockReturnThis(),
            is: vi.fn().mockReturnThis(),
            order: vi.fn().mockResolvedValue({ data: [rawSchedule], error: null })
        };

        const mockLicensesChain = {
            select: vi.fn().mockReturnThis(),
            eq: vi.fn().mockResolvedValue({
                data: [{ schedule_id: null, is_legacy_unscoped: true, payment_status: 'Aprovado', valid_until: '2027-04-02', classes_amount: 1 }],
                error: null
            })
        };

        mockFrom.mockImplementation((table: string) => {
            if (table === 'schedules') return mockSchedulesChain;
            if (table === 'licenses') return mockLicensesChain;
            return {};
        });

        const schedules = await scheduleService.getSchedules();

        expect(schedules.length).toBe(1);
        expect(schedules[0].isLicensed).toBe(true);
        expect(schedules[0].licenseStatus).toBe('Aprovado');
        expect(schedules[0].fixedLessons).toEqual(approvedLessons);
    });

    it('getSchedules: licença legada com cupo insuficiente não libera a grade', async () => {
        const rawSchedule = {
            id: 'schedule-many-classes',
            user_id: 'test-user-id',
            is_licensed: false,
            created_at: '2026-10-02T12:00:00Z',
            data: {
                institution: { name: 'Centro Esperança' },
                classes: [{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }],
                fixedLessons: []
            }
        };

        const mockSchedulesChain = {
            select: vi.fn().mockReturnThis(),
            eq: vi.fn().mockReturnThis(),
            is: vi.fn().mockReturnThis(),
            order: vi.fn().mockResolvedValue({ data: [rawSchedule], error: null })
        };

        const mockLicensesChain = {
            select: vi.fn().mockReturnThis(),
            eq: vi.fn().mockResolvedValue({
                data: [{ schedule_id: null, is_legacy_unscoped: true, payment_status: 'Aprovado', valid_until: '2027-04-02', classes_amount: 1 }],
                error: null
            })
        };

        mockFrom.mockImplementation((table: string) => {
            if (table === 'schedules') return mockSchedulesChain;
            if (table === 'licenses') return mockLicensesChain;
            return {};
        });

        const schedules = await scheduleService.getSchedules();
        expect(schedules[0].isLicensed).toBe(false);
        expect(schedules[0].fixedLessons).toEqual([]);
    });

    it('getSchedules: licença com schedule_id nulo sem is_legacy_unscoped não libera outra grade', async () => {
        const rawSchedule = {
            id: 'other-schedule-id',
            user_id: 'test-user-id',
            is_licensed: false,
            created_at: '2026-10-02T12:00:00Z',
            data: {
                institution: { name: 'Escola Nova' },
                classes: [{ id: 'c1', name: '8A' }],
                fixedLessons: [{ classId: 'leak', subjectId: 'leak', teacherId: 'leak', day: 'Segunda', slotIndex: 0 }]
            }
        };

        const mockSchedulesChain = {
            select: vi.fn().mockReturnThis(),
            eq: vi.fn().mockReturnThis(),
            is: vi.fn().mockReturnThis(),
            order: vi.fn().mockResolvedValue({ data: [rawSchedule], error: null })
        };

        const mockLicensesChain = {
            select: vi.fn().mockReturnThis(),
            eq: vi.fn().mockResolvedValue({
                data: [{ schedule_id: null, is_legacy_unscoped: false, payment_status: 'Aprovado', valid_until: '2027-04-02', classes_amount: 10 }],
                error: null
            })
        };

        mockFrom.mockImplementation((table: string) => {
            if (table === 'schedules') return mockSchedulesChain;
            if (table === 'licenses') return mockLicensesChain;
            return {};
        });

        const schedules = await scheduleService.getSchedules();
        expect(schedules[0].isLicensed).toBe(false);
        expect(schedules[0].fixedLessons).toEqual([]);
    });

    it('saveSchedule: aborta atualização quando a pré-leitura da grade falha para evitar perda de logo', async () => {
        const inputData: SetupData = {
            id: '44444444-4444-4444-4444-444444444444',
            version: 2,
            institution: { name: 'CETI', shift: 'Integral', year: '2026', additionalInfo: '' },
            classes: [],
            subjects: [],
            teachers: [],
            schedule: [{ day: 'Segunda', slots: [{ id: '1', type: 'AULA', start: '07:00', end: '07:50' }] }],
            groupingOptions: {
                minimizeMovement: false,
                clusterLessons: true,
                distributionType: 'consecutive',
                doubleLessons: 'allowed',
                maxWindows: 0,
                syncLunch: true
            },
            fixedLessons: []
        };

        const chain = {
            update: vi.fn().mockReturnThis(),
            eq: vi.fn().mockReturnThis(),
            is: vi.fn().mockReturnThis(),
            select: vi.fn().mockReturnThis(),
            single: vi.fn().mockResolvedValue({
                data: null,
                error: new Error('network error')
            }),
            maybeSingle: vi.fn()
        };

        mockFrom.mockImplementation((table: string) => table === 'schedules' ? chain : {});

        await expect(scheduleService.saveSchedule(inputData)).rejects.toThrow('network error');
        expect(chain.update).not.toHaveBeenCalled();
    });

    it('getSchedules: deve manter grade bloqueada enquanto aguarda aprovação do administrador', async () => {
        const rawSchedule = {
            id: 'schedule-pending-review',
            user_id: 'test-user-id',
            is_licensed: false,
            created_at: '2026-10-02T12:00:00Z',
            data: {
                institution: { name: 'Centro Esperança' },
                fixedLessons: [{ classId: 'c1', subjectId: 's1', teacherId: 't1', day: 'Segunda', slotIndex: 0 }]
            }
        };

        const mockSchedulesChain = {
            select: vi.fn().mockReturnThis(),
            eq: vi.fn().mockReturnThis(),
            is: vi.fn().mockReturnThis(),
            order: vi.fn().mockResolvedValue({ data: [rawSchedule], error: null })
        };

        const mockLicensesChain = {
            select: vi.fn().mockReturnThis(),
            eq: vi.fn().mockResolvedValue({
                data: [{ schedule_id: null, payment_status: 'Aguardando', valid_until: null }],
                error: null
            })
        };

        mockFrom.mockImplementation((table: string) => {
            if (table === 'schedules') return mockSchedulesChain;
            if (table === 'licenses') return mockLicensesChain;
            return {};
        });

        const schedules = await scheduleService.getSchedules();

        expect(schedules.length).toBe(1);
        expect(schedules[0].isLicensed).toBe(false);
        expect(schedules[0].licenseStatus).toBe('Aguardando');
        expect(schedules[0].fixedLessons).toEqual([]);
    });

    it('getSchedules: deve liberar fixedLessons quando o usuário for administrador', async () => {
        mockRpc.mockImplementation((rpcName: string) => {
            if (rpcName === 'is_current_user_admin') {
                return Promise.resolve({ data: true, error: null });
            }
            return Promise.resolve({ data: null, error: null });
        });

        const rawSchedule = {
            id: 'admin-sched-id',
            user_id: 'test-user-id',
            is_licensed: false,
            created_at: '2026-09-01T12:00:00Z',
            data: {
                institution: { name: 'Escola Admin' },
                fixedLessons: [{ classId: 'c1', subjectId: 's1', teacherId: 't1', day: 'Segunda', slotIndex: 0 }]
            }
        };

        const mockSchedulesChain = {
            select: vi.fn().mockReturnThis(),
            eq: vi.fn().mockReturnThis(),
            is: vi.fn().mockReturnThis(),
            order: vi.fn().mockResolvedValue({ data: [rawSchedule], error: null })
        };

        mockFrom.mockImplementation((table: string) => {
            if (table === 'schedules') return mockSchedulesChain;
            if (table === 'licenses') return { select: vi.fn().mockReturnThis(), eq: vi.fn().mockResolvedValue({ data: [], error: null }) };
            return {};
        });

        const schedules = await scheduleService.getSchedules();

        expect(schedules.length).toBe(1);
        expect(schedules[0].isLicensed).toBe(true);
        expect(schedules[0].licenseStatus).toBe('Aprovado');
        expect(schedules[0].fixedLessons).toHaveLength(1);
    });
});

