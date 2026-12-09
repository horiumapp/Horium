import { describe, it, expect } from 'vitest';
import { runGeneratorEngine, parseGroupingRule, getMaxConsecutiveStreak } from '../timetableWorker';
import { SetupData } from '../../types';

describe('Pedagogical Grouping Constraints and Max Consecutive Streaks', () => {
    describe('parseGroupingRule', () => {
        it('parses default Horium rule correctly (max 2 daily, max 2 consecutive)', () => {
            const rule = parseGroupingRule('Agrupar no máximo 2 aulas por dia SEGUIDAS');
            expect(rule.maxDaily).toBe(2);
            expect(rule.maxConsecutive).toBe(2);
            expect(rule.allowConsecutive).toBe(true);
        });

        it('parses intercalated rules (maxConsecutive = 1, allowConsecutive = false)', () => {
            const rule = parseGroupingRule('Permitir no máximo 2 aulas por dia INTERCALADAS');
            expect(rule.maxDaily).toBe(2);
            expect(rule.maxConsecutive).toBe(1);
            expect(rule.allowConsecutive).toBe(false);
        });

        it('parses max 1 lesson per day', () => {
            const rule = parseGroupingRule('No máximo 1 aula por dia');
            expect(rule.maxDaily).toBe(1);
            expect(rule.maxConsecutive).toBe(1);
            expect(rule.allowConsecutive).toBe(false);
        });

        it('parses triple lessons (maxConsecutive = 3)', () => {
            const rule = parseGroupingRule('Agrupar no máximo 3 aulas por dia SEGUIDAS');
            expect(rule.maxDaily).toBe(3);
            expect(rule.maxConsecutive).toBe(3);
            expect(rule.allowConsecutive).toBe(true);
        });
    });

    describe('getMaxConsecutiveStreak', () => {
        it('calculates streaks correctly', () => {
            expect(getMaxConsecutiveStreak([])).toBe(0);
            expect(getMaxConsecutiveStreak([1])).toBe(1);
            expect(getMaxConsecutiveStreak([1, 2])).toBe(2);
            expect(getMaxConsecutiveStreak([1, 2, 3])).toBe(3); // 3 tempos seguidos
            expect(getMaxConsecutiveStreak([1, 3, 4])).toBe(2);
            expect(getMaxConsecutiveStreak([4, 2, 3])).toBe(3); // unordered
            expect(getMaxConsecutiveStreak([0, 2, 4])).toBe(1); // intercaladas
        });
    });

    describe('Timetable Engine Generation under Grouping Constraints', () => {
        it('NEVER creates 3 consecutive periods of the same subject under default rule', async () => {
            // Recreating the exact scenario from user:
            // Turma 1º A has Ciências (3 lessons), Matemática (4 lessons), Português (4 lessons), História (3 lessons), Geografia (3 lessons), Artes (2 lessons), EdFísica (2 lessons), Espanhol (2 lessons)
            // Total 23 lessons in a 5-day, 5-slot week (25 total slots)
            const setupData: any = {
                classes: [
                    {
                        id: 'c1',
                        name: '1º A',
                        lessonsPerSubject: {
                            's_cie': 3, // Carla
                            's_mat': 4, // Jackson
                            's_por': 4, // Ana Paula
                            's_his': 3, // Diego
                            's_geo': 3, // Elisa
                            's_art': 2, // Fabiano
                            's_efis': 2, // Gabriela
                            's_esp': 2  // Isabela
                        }
                    }
                ],
                teachers: [
                    { id: 't_carla', name: 'Carla', subjects: ['s_cie'], classAssignments: { 's_cie': { 'c1': 'OBRIGATORIAMENTE' } } },
                    { id: 't_jackson', name: 'Jackson', subjects: ['s_mat'], classAssignments: { 's_mat': { 'c1': 'OBRIGATORIAMENTE' } } },
                    { id: 't_anapaula', name: 'Ana Paula', subjects: ['s_por'], classAssignments: { 's_por': { 'c1': 'OBRIGATORIAMENTE' } } },
                    { id: 't_diego', name: 'Diego', subjects: ['s_his'], classAssignments: { 's_his': { 'c1': 'OBRIGATORIAMENTE' } } },
                    { id: 't_elisa', name: 'Elisa', subjects: ['s_geo'], classAssignments: { 's_geo': { 'c1': 'OBRIGATORIAMENTE' } } },
                    { id: 't_fabiano', name: 'Fabiano', subjects: ['s_art'], classAssignments: { 's_art': { 'c1': 'OBRIGATORIAMENTE' } } },
                    { id: 't_gabriela', name: 'Gabriela', subjects: ['s_efis'], classAssignments: { 's_efis': { 'c1': 'OBRIGATORIAMENTE' } } },
                    { id: 't_isabela', name: 'Isabela', subjects: ['s_esp'], classAssignments: { 's_esp': { 'c1': 'OBRIGATORIAMENTE' } } }
                ],
                subjects: [
                    { id: 's_cie', name: 'Ciências' },
                    { id: 's_mat', name: 'Matemática' },
                    { id: 's_por', name: 'Português' },
                    { id: 's_his', name: 'História' },
                    { id: 's_geo', name: 'Geografia' },
                    { id: 's_art', name: 'Artes' },
                    { id: 's_efis', name: 'Educação Física' },
                    { id: 's_esp', name: 'Espanhol' }
                ],
                generalGrouping: 'Agrupar no máximo 2 aulas por dia SEGUIDAS',
                weekConfig: {
                    activeDays: ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta'],
                    lessonsPerDayGlobal: 5
                }
            };

            const result = await runGeneratorEngine(setupData);

            expect(result.failures).toHaveLength(0);
            expect(result.fixedLessons).toHaveLength(23);

            // Group by class, day, subject to verify streaks and daily counts
            const daySubjectMap: Record<string, number[]> = {};
            const dayTeacherMap: Record<string, number[]> = {};

            result.fixedLessons.forEach(fl => {
                const subKey = `${fl.classId}|${fl.day}|${fl.subjectId}`;
                const teachKey = `${fl.classId}|${fl.day}|${fl.teacherId}`;

                if (!daySubjectMap[subKey]) daySubjectMap[subKey] = [];
                if (!dayTeacherMap[teachKey]) dayTeacherMap[teachKey] = [];

                daySubjectMap[subKey].push(fl.slotIndex);
                dayTeacherMap[teachKey].push(fl.slotIndex);
            });

            // CRITÉRIO FUNDAMENTAL: Nenhuma matéria pode ter mais de 2 aulas no mesmo dia
            // e JAMAIS pode ter 3 tempos seguidos!
            Object.entries(daySubjectMap).forEach(([key, slots]) => {
                const streak = getMaxConsecutiveStreak(slots);
                expect(slots.length, `Matéria ${key} excedeu 2 aulas no mesmo dia`).toBeLessThanOrEqual(2);
                expect(streak, `Matéria ${key} formou ${streak} tempos seguidos (máximo permitido é 2)`).toBeLessThanOrEqual(2);
            });

            // O mesmo professor na mesma turma não pode ter 3 tempos seguidos
            Object.entries(dayTeacherMap).forEach(([key, slots]) => {
                const streak = getMaxConsecutiveStreak(slots);
                expect(streak, `Professor ${key} formou ${streak} tempos seguidos (máximo permitido é 2)`).toBeLessThanOrEqual(2);
            });

            // Verificar especificamente a Carla (Ciências - 3 aulas)
            const carlaLessons = result.fixedLessons.filter(fl => fl.teacherId === 't_carla');
            expect(carlaLessons).toHaveLength(3);

            // As 3 aulas da Carla devem estar distribuídas em 2 dias (ex: 2 em um dia e 1 em outro)
            const carlaDays = new Set(carlaLessons.map(fl => fl.day));
            expect(carlaDays.size, 'As 3 aulas de Ciências devem estar divididas em pelo menos 2 dias').toBeGreaterThanOrEqual(2);
        });

        it('strictly enforces Intercalated rules when requested (no consecutive periods)', async () => {
            const setupData: any = {
                classes: [
                    {
                        id: 'c1',
                        name: '6º A',
                        lessonsPerSubject: { 's1': 4, 's2': 4 }
                    }
                ],
                teachers: [
                    { id: 't1', name: 'Prof 1', subjects: ['s1'], classAssignments: { 's1': { 'c1': 'OBRIGATORIAMENTE' } } },
                    { id: 't2', name: 'Prof 2', subjects: ['s2'], classAssignments: { 's2': { 'c1': 'OBRIGATORIAMENTE' } } }
                ],
                subjects: [
                    { id: 's1', name: 'Matemática' },
                    { id: 's2', name: 'História' }
                ],
                generalGrouping: 'Permitir no máximo 2 aulas por dia INTERCALADAS',
                weekConfig: {
                    activeDays: ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta'],
                    lessonsPerDayGlobal: 5
                }
            };

            const result = await runGeneratorEngine(setupData);
            expect(result.failures).toHaveLength(0);

            const daySubjectMap: Record<string, number[]> = {};
            result.fixedLessons.forEach(fl => {
                const key = `${fl.day}|${fl.subjectId}`;
                if (!daySubjectMap[key]) daySubjectMap[key] = [];
                daySubjectMap[key].push(fl.slotIndex);
            });

            // Intercaladas: streak must never exceed 1
            Object.entries(daySubjectMap).forEach(([key, slots]) => {
                const streak = getMaxConsecutiveStreak(slots);
                expect(streak, `Matéria ${key} teve aulas consecutivas quando a regra exige INTERCALADAS`).toBeLessThanOrEqual(1);
            });
        });

        it('regenerates a fresh timetable when reprocessed and does not lock previous generated results', async () => {
            const setupData: any = {
                classes: [
                    { id: 'c1', name: '1º A', lessonsPerSubject: { 's1': 4, 's2': 4, 's3': 4 } }
                ],
                teachers: [
                    { id: 't1', name: 'Prof 1', subjects: ['s1'], classAssignments: { 's1': { 'c1': 'OBRIGATORIAMENTE' } } },
                    { id: 't2', name: 'Prof 2', subjects: ['s2'], classAssignments: { 's2': { 'c1': 'OBRIGATORIAMENTE' } } },
                    { id: 't3', name: 'Prof 3', subjects: ['s3'], classAssignments: { 's3': { 'c1': 'OBRIGATORIAMENTE' } } }
                ],
                subjects: [
                    { id: 's1', name: 'Matemática' },
                    { id: 's2', name: 'Português' },
                    { id: 's3', name: 'Ciências' }
                ],
                weekConfig: {
                    activeDays: ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta'],
                    lessonsPerDayGlobal: 5
                }
            };

            // 1ª Geração
            const firstResult = await runGeneratorEngine(setupData);
            expect(firstResult.fixedLessons).toHaveLength(12);

            // Simula reprocessamento onde o estado anterior continha status 'Finalizado' e as fixedLessons da 1ª rodada
            const reprocessData = {
                ...setupData,
                status: 'Finalizado',
                fixedLessons: firstResult.fixedLessons
            };

            const secondResult = await runGeneratorEngine(reprocessData);
            expect(secondResult.fixedLessons).toHaveLength(12);
            expect(secondResult.failures).toHaveLength(0);

            // Nenhuma matéria pode exceder o limite diário de 2 aulas
            const dayMap: Record<string, number[]> = {};
            secondResult.fixedLessons.forEach(fl => {
                const k = `${fl.day}|${fl.subjectId}`;
                if (!dayMap[k]) dayMap[k] = [];
                dayMap[k].push(fl.slotIndex);
            });
            Object.values(dayMap).forEach(slots => {
                expect(slots.length).toBeLessThanOrEqual(2);
                expect(getMaxConsecutiveStreak(slots)).toBeLessThanOrEqual(2);
            });
        });

        it('gives a 2-day teacher the first 5 periods each day for 10 lessons', async () => {
            const availability: Record<string, 'D' | 'ND'> = {};
            const juridicoAvailability: Record<string, 'D' | 'ND'> = {};
            for (let d = 0; d < 5; d++) {
                for (let s = 0; s < 7; s++) {
                    availability[`${d}-${s}`] = (d === 1 || d === 2) && s < 5 ? 'D' : 'ND';
                    juridicoAvailability[`${d}-${s}`] = (d === 3 || d === 4) && s < 5 ? 'D' : 'ND';
                }
            }

            const classes = Array.from({ length: 10 }, (_, index) => ({
                id: `c_${index}`,
                name: `Turma ${index + 1}`,
                lessonsPerSubject: {
                    s_info: 1,
                    s_jur: 1,
                    s_mat: 2
                }
            }));

            const setupData: any = {
                classes,
                teachers: [
                    {
                        id: 't_info',
                        name: 'Informática',
                        subjects: ['s_info'],
                        availability,
                        classAssignments: {
                            s_info: Object.fromEntries(classes.map(classroom => [classroom.id, 'OBRIGATORIAMENTE']))
                        }
                    },
                    {
                        id: 't_jur',
                        name: 'Jurídico',
                        subjects: ['s_jur'],
                        availability: juridicoAvailability,
                        classAssignments: {
                            s_jur: Object.fromEntries(classes.map(classroom => [classroom.id, 'OBRIGATORIAMENTE']))
                        }
                    },
                    {
                        id: 't_mat',
                        name: 'Matemática',
                        subjects: ['s_mat'],
                        classAssignments: {
                            s_mat: Object.fromEntries(classes.map(classroom => [classroom.id, 'OBRIGATORIAMENTE']))
                        }
                    }
                ],
                subjects: [
                    { id: 's_info', name: 'Informática' },
                    { id: 's_jur', name: 'Jurídico' },
                    { id: 's_mat', name: 'Matemática' }
                ],
                generalGrouping: 'Agrupar no máximo 2 aulas por dia SEGUIDAS',
                weekConfig: {
                    activeDays: ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta'],
                    lessonsPerDayGlobal: 7
                }
            };

            const result = await runGeneratorEngine(setupData);
            expect(result.failures).toHaveLength(0);
            expect(result.fixedLessons).toHaveLength(40);
            for (const classroom of classes) {
                const placed = result.fixedLessons.filter(lesson => lesson.classId === classroom.id);
                expect(placed).toHaveLength(4);
            }
            const assertPacked = (teacherId: string, days: string[]) => {
                const lessons = result.fixedLessons.filter(lesson => lesson.teacherId === teacherId);
                expect(lessons).toHaveLength(10);
                const byDay: Record<string, number[]> = {};
                lessons.forEach(lesson => {
                    if (!byDay[lesson.day]) byDay[lesson.day] = [];
                    byDay[lesson.day].push(lesson.slotIndex);
                    expect(lesson.slotIndex).toBeLessThan(5);
                });
                expect(Object.keys(byDay).sort()).toEqual([...days].sort());
                Object.values(byDay).forEach(slots => expect(slots).toHaveLength(5));
            };
            assertPacked('t_info', ['Terça', 'Quarta']);
            assertPacked('t_jur', ['Quinta', 'Sexta']);
        });

        it('fills every class period when the weekly load matches the grid', async () => {
            const classCount = 5;
            const classes = Array.from({ length: classCount }, (_, index) => ({
                id: `c_${index}`,
                name: `${index + 1}º 01`,
                lessonsPerSubject: { s_info: 2, s1: 5, s2: 5, s3: 5, s4: 5, s5: 3 }
            }));
            const availability: Record<string, 'D' | 'ND'> = {};
            for (let d = 0; d < 5; d++) {
                for (let s = 0; s < 5; s++) availability[`${d}-${s}`] = (d === 1 || d === 2) ? 'D' : 'ND';
            }
            const teachers = [
                {
                    id: 't_info',
                    name: 'Informática',
                    subjects: ['s_info'],
                    availability,
                    classAssignments: { s_info: Object.fromEntries(classes.map(classroom => [classroom.id, 'OBRIGATORIAMENTE'])) }
                },
                ...['s1', 's2', 's3', 's4', 's5'].map((subjectId, index) => ({
                    id: `t_${index}`,
                    name: `Prof ${index}`,
                    subjects: [subjectId],
                    classAssignments: { [subjectId]: Object.fromEntries(classes.map(classroom => [classroom.id, 'OBRIGATORIAMENTE'])) }
                }))
            ];
            const result = await runGeneratorEngine({
                classes,
                teachers,
                subjects: [
                    { id: 's_info', name: 'Informática' },
                    { id: 's1', name: 'Português' },
                    { id: 's2', name: 'Matemática' },
                    { id: 's3', name: 'História' },
                    { id: 's4', name: 'Geografia' },
                    { id: 's5', name: 'Ciências' }
                ],
                generalGrouping: 'Agrupar no máximo 2 aulas por dia SEGUIDAS',
                weekConfig: { activeDays: ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta'], lessonsPerDayGlobal: 5 }
            } as any);

            expect(result.failures).toHaveLength(0);
            expect(result.fixedLessons).toHaveLength(classCount * 25);
            for (const classroom of classes) {
                const slots = new Set(result.fixedLessons.filter(lesson => lesson.classId === classroom.id).map(lesson => `${lesson.day}|${lesson.slotIndex}`));
                expect(slots.size).toBe(25);
            }
            const infoByDay: Record<string, number> = {};
            result.fixedLessons.filter(lesson => lesson.teacherId === 't_info').forEach(lesson => {
                infoByDay[lesson.day] = (infoByDay[lesson.day] || 0) + 1;
                expect(lesson.slotIndex).toBeLessThan(5);
            });
            expect(infoByDay['Terça']).toBe(5);
            expect(infoByDay['Quarta']).toBe(5);
        }, 20000);

        it('correctly allocates 10 lessons for a teacher available on 2 days (e.g. CETAM-INFO)', async () => {
            // Days: Segunda (0), Terça (1), Quarta (2), Quinta (3), Sexta (4)
            // Teacher CETAM-INFO is available only on Terça (1) and Quarta (2)
            const availability: Record<string, 'D' | 'ND'> = {};
            for (let d = 0; d < 5; d++) {
                for (let s = 0; s < 5; s++) {
                    // Only available on Terça (d=1) and Quarta (d=2)
                    availability[`${d}-${s}`] = (d === 1 || d === 2) ? 'D' : 'ND';
                }
            }

            const setupData: any = {
                classes: [
                    {
                        id: 'c_201',
                        name: '2º 01',
                        lessonsPerSubject: { 's_info': 10 }
                    }
                ],
                teachers: [
                    {
                        id: 't_cetam_info',
                        name: 'CETAM-INFO',
                        subjects: ['s_info'],
                        availability,
                        classAssignments: { 's_info': { 'c_201': 'OBRIGATORIAMENTE' } }
                    }
                ],
                subjects: [
                    { id: 's_info', name: 'Informática' }
                ],
                generalGrouping: 'Agrupar no máximo 2 aulas por dia SEGUIDAS',
                weekConfig: {
                    activeDays: ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta'],
                    lessonsPerDayGlobal: 5
                }
            };

            const result = await runGeneratorEngine(setupData);
            expect(result.failures).toHaveLength(0);
            expect(result.fixedLessons).toHaveLength(10);
            
            // Check that all 10 lessons were allocated on Terça and Quarta (5 on each)
            const tercaLessons = result.fixedLessons.filter(fl => fl.day === 'Terça');
            const quartaLessons = result.fixedLessons.filter(fl => fl.day === 'Quarta');
            expect(tercaLessons).toHaveLength(5);
        });

        it('successfully allocates 100% of workload for morning-only teacher (like Gleugila) and high-density schedule with zero failures', async () => {
            // 8 classes, 7 slots per day (slots 0-3 morning, 4-6 afternoon), 5 days = 35 slots per class
            const classes = Array.from({ length: 8 }, (_, i) => ({
                id: `c_${i + 1}`,
                name: `Turma ${i + 1}`,
                lessonsPerSubject: {
                    's_soci': 1, // Morning only teacher (8 lessons)
                    's_cie': 3,  // Teacher 2 (24 lessons)
                    's_qui': 3,  // Teacher 3 (24 lessons)
                    's_mat': 4,  // Teacher 4 (32 lessons)
                    's_por': 4   // Teacher 5 (32 lessons)
                }
            }));

            // Teacher 1: available ONLY morning (slots 0-3) on all 5 days
            const tSociAvail: Record<string, 'D' | 'ND'> = {};
            for (let d = 0; d < 5; d++) {
                for (let s = 0; s < 7; s++) {
                    tSociAvail[`${d}-${s}`] = s <= 3 ? 'D' : 'ND';
                }
            }

            const teachers = [
                {
                    id: 't_soci',
                    name: 'Gleugila (SOCI)',
                    subjects: ['s_soci'],
                    availability: tSociAvail,
                    classAssignments: {
                        's_soci': Object.fromEntries(classes.map(c => [c.id, 'OBRIGATORIAMENTE']))
                    }
                },
                {
                    id: 't_cie',
                    name: 'Adriano (CIEN)',
                    subjects: ['s_cie'],
                    classAssignments: {
                        's_cie': Object.fromEntries(classes.map(c => [c.id, 'OBRIGATORIAMENTE']))
                    }
                },
                {
                    id: 't_qui',
                    name: 'Kenny (QUI)',
                    subjects: ['s_qui'],
                    classAssignments: {
                        's_qui': Object.fromEntries(classes.map(c => [c.id, 'OBRIGATORIAMENTE']))
                    }
                },
                {
                    id: 't_mat',
                    name: 'Professor MAT',
                    subjects: ['s_mat'],
                    classAssignments: {
                        's_mat': Object.fromEntries(classes.map(c => [c.id, 'OBRIGATORIAMENTE']))
                    }
                },
                {
                    id: 't_por',
                    name: 'Professor POR',
                    subjects: ['s_por'],
                    classAssignments: {
                        's_por': Object.fromEntries(classes.map(c => [c.id, 'OBRIGATORIAMENTE']))
                    }
                }
            ];

            const subjects = [
                { id: 's_soci', name: 'Sociologia' },
                { id: 's_cie', name: 'Ciências' },
                { id: 's_qui', name: 'Química' },
                { id: 's_mat', name: 'Matemática' },
                { id: 's_por', name: 'Português' }
            ];

            const totalRequested = 8 * (1 + 3 + 3 + 4 + 4); // 120 lessons

            const setupData: any = {
                classes,
                teachers,
                subjects,
                generalGrouping: 'Agrupar no máximo 2 aulas por dia SEGUIDAS',
                weekConfig: {
                    activeDays: ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta'],
                    lessonsPerDayGlobal: 7
                }
            };

            const result = await runGeneratorEngine(setupData);
            expect(result.failures).toHaveLength(0);
            expect(result.fixedLessons).toHaveLength(totalRequested);

            // Verify morning-only teacher has 100% of their 8 lessons placed strictly in morning (slot <= 3)
            const sociLessons = result.fixedLessons.filter(fl => fl.teacherId === 't_soci');
            expect(sociLessons).toHaveLength(8);
            sociLessons.forEach(l => {
                expect(l.slotIndex).toBeLessThanOrEqual(3);
            });

            // Verify Adriano (CIEN) has 100% of his 24 lessons placed
            const cieLessons = result.fixedLessons.filter(fl => fl.teacherId === 't_cie');
            expect(cieLessons).toHaveLength(24);

            // Verify Kenny (QUI) has 100% of his 24 lessons placed
            const quiLessons = result.fixedLessons.filter(fl => fl.teacherId === 't_qui');
            expect(quiLessons).toHaveLength(24);
        });

        it('treats "Não Especificado" in detailed/teacher groupings as unset and falls back to generalGrouping', async () => {
            const setupData: any = {
                classes: [
                    { id: 'c1', name: '1º A', lessonsPerSubject: { s1: 2 } }
                ],
                teachers: [
                    { id: 't1', name: 'Ana', subjects: ['s1'], classAssignments: { s1: { c1: 'OBRIGATORIAMENTE' } } }
                ],
                subjects: [
                    { id: 's1', name: 'Artes' }
                ],
                assignmentGroupings: { 't1|c1|s1': 'Não Especificado' },
                teacherGroupings: { 't1': 'Não Especificado' },
                generalGrouping: 'No máximo 1 aula por dia',
                weekConfig: {
                    activeDays: ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta'],
                    lessonsPerDayGlobal: 5
                }
            };

            const result = await runGeneratorEngine(setupData);
            expect(result.failures).toHaveLength(0);
            expect(result.fixedLessons).toHaveLength(2);
            expect(new Set(result.fixedLessons.map(l => l.day)).size).toBe(2);
        });
    });
});
