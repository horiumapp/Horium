import { describe, expect, it } from 'vitest';
import type { FixedLesson, SetupData } from '../../types';
import { classReturns, repairClassReturns, reusableWeek } from '../classContinuity';
import { parseGroupingRule, runGeneratorEngine } from '../timetableWorker';

const mon = 'Segunda', tue = 'Terça';
const lesson = (day: string, slotIndex: number, classId: string, teacherId: string, subjectId: string): FixedLesson =>
    ({ day, slotIndex, classId, teacherId, subjectId });

function school(board: FixedLesson[], days: string[], width: number): SetupData {
    const subjects = [...new Set(board.map(l => l.subjectId))];
    return {
        institution: { name: 'Teste', shift: '', year: '', additionalInfo: '' },
        weekConfig: { activeDays: days, lessonsPerDayGlobal: width, durationMinute: 50, startHour: 7, startMinute: 0, intervals: [] },
        schedule: [],
        groupingOptions: { minimizeMovement: true, clusterLessons: false, doubleLessons: 'allowed', distributionType: 'consecutive', maxWindows: 1, syncLunch: false },
        subjects: subjects.map(id => ({ id, name: id, shortName: id, category: '', color: '' })),
        teachers: [...new Set(board.map(l => l.teacherId))].map(id => ({
            id, name: id, department: '', shifts: [], subjects: subjects.filter(s => board.some(l => l.teacherId === id && l.subjectId === s)),
            classAssignments: Object.fromEntries(subjects.map(s => [s, Object.fromEntries(
                board.filter(l => l.teacherId === id && l.subjectId === s).map(l => [l.classId, 'OBRIGATORIAMENTE'])
            )])),
        })),
        classes: [...new Set(board.map(l => l.classId))].map(id => ({
            id, name: id, students: 0, room: '', subjects,
            lessonsPerSubject: Object.fromEntries(subjects.map(s => [s, board.filter(l => l.classId === id && l.subjectId === s).length])),
        })),
    };
}

// Independent of the solver: quota by teacher/class/subject, exclusive slots and
// a single uninterrupted run per teacher/class/day, even across different subjects.
function check(before: FixedLesson[], after: FixedLesson[], gaps = 0) {
    const quota = (b: FixedLesson[]) => b.map(l => [l.teacherId, l.classId, l.subjectId].join('|')).sort();
    expect(quota(after)).toEqual(quota(before));
    for (const resource of ['teacherId', 'classId'] as const) {
        expect(new Set(after.map(l => `${l[resource]}:${l.day}:${l.slotIndex}`)).size).toBe(after.length);
    }
    let runs = 0;
    for (const t of new Set(after.map(l => l.teacherId))) for (const c of new Set(after.map(l => l.classId))) {
        for (const d of new Set(after.map(l => l.day))) {
            const slots = after.filter(l => l.teacherId === t && l.classId === c && l.day === d).map(l => l.slotIndex).sort((a, b) => a - b);
            runs += slots.slice(1).filter((s, i) => s !== slots[i] + 1).length;
        }
    }
    expect(runs).toBe(gaps);
}

const crossed = () => [
    { ...lesson(mon, 0, 'X', 'T', 'bio'), isManual: true }, lesson(mon, 1, 'X', 'H', 'mat'),
    lesson(mon, 2, 'X', 'T', 'cien'), lesson(mon, 3, 'X', 'H', 'mat'),
    lesson(mon, 0, 'Y', 'H', 'mat'), lesson(mon, 1, 'Y', 'T', 'bio'),
    lesson(mon, 2, 'Y', 'H', 'mat'), lesson(mon, 3, 'Y', 'T', 'cien'),
];

describe('continuidade da turma no resultado entregue', () => {
    it('reorganiza simultaneamente duas turmas cheias: nenhuma troca isolada seria legal', async () => {
        const before = crossed(), snapshot = structuredClone(before);
        const data = school(before, [mon], 4);
        data.pinnedLessons = [before[0]];
        expect(classReturns(before)).toHaveLength(4);
        const result = await runGeneratorEngine(data, undefined, { previousLessons: before });
        expect(result.failures).toEqual([]);
        check(before, result.fixedLessons);
        expect(result.fixedLessons).toContainEqual(before[0]);
        expect(before).toEqual(snapshot);
    });

    it('aplica a mesma regra ao gerar do zero, para todos os professores e em repetidas gerações', async () => {
        const board = crossed(), data = school(board, [mon], 4);
        data.pinnedLessons = [board[0]];
        for (let i = 0; i < 5; i++) {
            const result = await runGeneratorEngine(data);
            expect(result.failures).toEqual([]);
            check(board, result.fixedLessons);
            expect(result.fixedLessons).toContainEqual(board[0]);
        }
    });

    it('recupera a última aula sem recriar o retorno nem trocar a carga de professor', async () => {
        const full = crossed(), data = school(full, [mon], 4);
        const missing = full[2], partial = full.filter(l => l !== missing);
        const result = await repairClassReturns(data, partial, [mon], 4, () => parseGroupingRule(), [full[0]], 1500, { missing: [missing] });
        check(full, result);
        expect(result).toContainEqual(full[0]);
    });

    it('corrige 2º/5º e 3º/6º: mantém a dupla 2–1, separa as duas avulsas por dia e preserva o ND', async () => {
        const before = [
            lesson(mon, 1, 'A', 'T', 'cien'), lesson(mon, 4, 'A', 'T', 'cien'), lesson(tue, 4, 'A', 'T', 'cien'),
            lesson(mon, 2, 'B', 'T', 'bio'), lesson(mon, 5, 'B', 'T', 'bio'),
        ];
        const data = school(before, [mon, tue], 7);
        data.assignmentGroupings = { 'T|A|cien': '(Agrupar Parcial 2-1 SEGUIDAS)', 'T|B|bio': 'No máximo 1 aula por dia' };
        data.teachers[0].availability = { '0-3': 'ND', '1-3': 'ND' };
        data.teachers[0].dailyLimits = { '0': 3, '1': 3 };
        data.classes[0].timeConstraints = { '0-0': 'ND' };
        const result = await runGeneratorEngine(data, undefined, { previousLessons: before });
        expect(result.failures).toEqual([]);
        check(before, result.fixedLessons);
        expect(result.fixedLessons.some(l => l.slotIndex === 3 || (l.classId === 'A' && l.day === mon && l.slotIndex === 0))).toBe(false);
        expect(new Set(result.fixedLessons.filter(l => l.subjectId === 'bio').map(l => l.day)).size).toBe(2);
        const loads = [mon, tue].map(d => result.fixedLessons.filter(l => l.day === d && l.subjectId === 'cien').length).sort();
        expect(loads).toEqual([1, 2]);
        expect([mon, tue].every(d => result.fixedLessons.filter(l => l.day === d).length <= 3)).toBe(true);
    });

    it('um retorno imposto por fixações não perde aulas nem impede a correção de outra turma', async () => {
        const before = [lesson(mon, 0, 'A', 'T', 'bio'), lesson(mon, 2, 'A', 'T', 'cien'),
            lesson(mon, 0, 'B', 'H', 'mat'), lesson(mon, 2, 'B', 'H', 'mat')];
        const data = school(before, [mon], 3);
        data.pinnedLessons = before.slice(0, 2); // fixações legadas, sem isManual
        const after = await repairClassReturns(data, before, [mon], 3, () => parseGroupingRule(), data.pinnedLessons, 1500);
        check(before, after, 1);
        for (const pin of data.pinnedLessons) expect(after).toContainEqual(pin);
        expect(classReturns(after)[0].lesson.teacherId).toBe('T');
        expect(await repairClassReturns(data, before, [mon], 3, () => parseGroupingRule(), data.pinnedLessons, 0)).toBe(before);
    });

    it('descarta uma grade antiga se a carga, a atribuição, um bloqueio ou uma fixação mudou', async () => {
        const before = crossed(), data = school(before, [mon], 4);
        const valid = () => reusableWeek(data, before, [mon], 4, data.pinnedLessons ?? []);
        expect(valid()).toBe(true);
        data.classes[0].lessonsPerSubject.bio = 2;
        expect(valid()).toBe(false);
        data.classes[0].lessonsPerSubject.bio = 1;
        data.teachers[0].availability = { '0-0': 'ND' };
        expect(valid()).toBe(false);
        data.teachers[0].availability = {};
        data.pinnedLessons = [lesson(mon, 0, 'X', 'H', 'mat')];
        expect(valid()).toBe(false);
        data.pinnedLessons = [];
        data.teachers[0].classAssignments!.bio.X = 'NÃO';
        expect(valid()).toBe(false);
        const result = await runGeneratorEngine(data, undefined, { previousLessons: before });
        expect(result.failures.some(f => f.reason === 'NO_TEACHER' && f.classId === 'X' && f.subjectId === 'bio')).toBe(true);
    });
});
