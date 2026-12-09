import { describe, expect, it, vi, beforeEach } from 'vitest';
import { SetupData } from '../../types';

const { mockWriteXlsxFile, mockSaveAs } = vi.hoisted(() => ({
    mockWriteXlsxFile: vi.fn().mockImplementation(() => ({
        toBlob: vi.fn().mockResolvedValue(new Blob(['xlsx']))
    })),
    mockSaveAs: vi.fn()
}));

vi.mock('write-excel-file/browser', () => ({
    default: mockWriteXlsxFile
}));

vi.mock('file-saver', () => ({
    saveAs: mockSaveAs
}));

import { excelService, excelText, sanitizeFileName, sanitizeSheetName } from '../excelService';

describe('excelText', () => {
    it('mantém texto comum', () => {
        expect(excelText('Matemática')).toBe('Matemática');
    });

    it('impede que nome de turma vire fórmula na planilha', () => {
        expect(excelText('=1+1')).toBe("'=1+1");
        expect(excelText('+turma')).toBe("'+turma");
        expect(excelText('@cmd')).toBe("'@cmd");
        expect(excelText(' =SUM(A1)')).toBe("' =SUM(A1)");
        expect(excelText('\n=cmd')).toBe("'\n=cmd");
    });

    it('sanitiza nomes de arquivo e planilha', () => {
        expect(sanitizeFileName('Turma A/B: 1º*')).toBe('Turma A B 1º');
        const used = new Set<string>();
        expect(sanitizeSheetName('Segunda/Feira: [1]', used, 0)).toBe('Segunda Feira 1');
        expect(sanitizeSheetName('segunda/feira: [1]', used, 1)).toBe('segunda feira 1 2');
    });

    it('exportEntityView gera linhas de aula mesmo quando data.schedule está vazio', async () => {
        const data: SetupData = {
            institution: { name: 'Escola', shift: 'Manhã', year: '2026', additionalInfo: '' },
            weekConfig: {
                activeDays: ['Segunda', 'Terça'],
                startHour: 7,
                startMinute: 0,
                durationMinute: 50,
                lessonsPerDayGlobal: 2,
                intervals: []
            },
            schedule: [],
            subjects: [{ id: 's1', name: 'Matemática', shortName: 'MAT', color: '#136dec', category: 'Base' }],
            classes: [{ id: 'c1', name: '1º A/B', students: 30, room: '1', subjects: ['s1'], lessonsPerSubject: { s1: 1 } }],
            teachers: [{ id: 't1', name: 'Ana', department: 'Exatas', subjects: ['s1'], shifts: ['Manhã'] }],
            groupingOptions: {
                minimizeMovement: true,
                clusterLessons: true,
                distributionType: 'consecutive',
                doubleLessons: 'allowed',
                maxWindows: 2,
                syncLunch: false
            },
            fixedLessons: [{ classId: 'c1', subjectId: 's1', teacherId: 't1', day: 'Segunda', slotIndex: 0 }]
        };

        await excelService.exportEntityView('CLASS', 'c1', data);

        expect(mockWriteXlsxFile).toHaveBeenCalledTimes(1);
        const rows = mockWriteXlsxFile.mock.calls[0][0];
        // 3 header rows + 2 lesson rows synthesized from weekConfig
        expect(rows).toHaveLength(5);
        expect(rows[3][1].value).toContain('MAT');
        expect(mockSaveAs).toHaveBeenCalledWith(expect.any(Blob), 'Horário - 1º A B.xlsx');
    });
});
