import { SetupData, FixedLesson, SchedulingFailure, AvailabilityStatus } from '../types';
import { ensureScheduleSlots, normalizeGrouping } from '../utils/scheduleUtils';
import { runPreflightFeasibility } from './enginePreflight';
import { throwIfGeneratorAborted } from './generatorAbort';
import { classReturns, dailyGroupingIssues, repairClassReturns, reusableWeek } from './classContinuity';

export interface GroupingRule {
    maxDaily: number;
    maxConsecutive: number;
    allowConsecutive: boolean;
    requireDouble: boolean;
}

export function parseGroupingRule(rawGrouping?: string): GroupingRule {
    const g = (rawGrouping || '').toLowerCase().trim();

    // 1. No máximo 1 aula por dia / apenas avulsas
    if (g.includes('no máximo 1') || g.includes('1 aula por dia')) {
        return { maxDaily: 1, maxConsecutive: 1, allowConsecutive: false, requireDouble: false };
    }

    // 2. Aulas estritamente intercaladas (não permite tempos seguidos)
    // ATENÇÃO: NÃO acionar se for opção de aulas LIVRES (ex: 'LIVRES (Intercaladas ou Seguidas)')
    if (g.includes('intercalad') && !g.includes('livre') && !g.includes('ou seguidas') && !g.includes('seguidas')) {
        let maxD = 2;
        if (g.includes('3 aulas') || g.includes('máximo 3')) maxD = 3;
        else if (g.includes('4 aulas') || g.includes('máximo 4')) maxD = 4;
        else if (g.includes('5 aulas') || g.includes('máximo 5')) maxD = 5;
        return { maxDaily: maxD, maxConsecutive: 1, allowConsecutive: false, requireDouble: false };
    }

    // 3. Agrupamento Livre -> Sem limite artificial de aulas diárias ou consecutivas
    if (g.includes('agrupamento livre')) {
        return { maxDaily: 99, maxConsecutive: 99, allowConsecutive: true, requireDouble: false };
    }

    // 4. Aulas até 5 por dia (seguidas ou livres)
    if (g.includes('5 aulas') || g.includes('máximo 5') || g.includes('até 5')) {
        return { maxDaily: 5, maxConsecutive: 5, allowConsecutive: true, requireDouble: false };
    }

    // 5. Aulas até 4 por dia (seguidas ou livres)
    if (g.includes('4 aulas') || g.includes('máximo 4') || g.includes('até 4')) {
        return { maxDaily: 4, maxConsecutive: 4, allowConsecutive: true, requireDouble: false };
    }

    // 6. Aulas triplas / até 3 aulas por dia (seguidas ou livres)
    if (g.includes('tripla') || g.includes('3 aulas') || g.includes('máximo 3') || g.includes('até 3') || g.includes('3-2') || g.includes('3-1')) {
        return { maxDaily: 3, maxConsecutive: 3, allowConsecutive: true, requireDouble: false };
    }

    // 7. Aulas duplas obrigatórias
    if (g.includes('somente permitirá aulas duplas')) {
        return { maxDaily: 2, maxConsecutive: 2, allowConsecutive: true, requireDouble: true };
    }

    // 8. Padrão Horium e Escolas (No máximo 2 aulas por dia seguidas)
    return { maxDaily: 2, maxConsecutive: 2, allowConsecutive: true, requireDouble: false };
}

export function getMaxConsecutiveStreak(slots: number[]): number {
    if (slots.length === 0) return 0;
    const sorted = [...slots].sort((a, b) => a - b);
    let currentStreak = 1;
    let maxStreak = 1;
    for (let i = 1; i < sorted.length; i++) {
        if (sorted[i] === sorted[i - 1] + 1) {
            currentStreak++;
            if (currentStreak > maxStreak) maxStreak = currentStreak;
        } else if (sorted[i] !== sorted[i - 1]) {
            currentStreak = 1;
        }
    }
    return maxStreak;
}

function popcount(n: number): number {
    let c = 0;
    while (n) {
        n &= n - 1;
        c++;
    }
    return c;
}

function maxStreakFromMask(mask: number, slotCount: number): number {
    let best = 0;
    let cur = 0;
    for (let i = 0; i < slotCount; i++) {
        if (mask & (1 << i)) {
            cur++;
            if (cur > best) best = cur;
        } else {
            cur = 0;
        }
    }
    return best;
}

interface Assignment {
    teacherId: string;
    classId: string;
    subjectId: string;
    lessons: number;
    grouping: string;
    rule: GroupingRule;
}

interface Block {
    assignment: Assignment;
    size: number;
    consecutive: boolean;
}

function diagnosePlacementFailure(opts: {
    assignment: Assignment;
    teacherFreeSlots: number;
    classFreeSlots: number;
    teacherName?: string;
    className?: string;
    subjectName?: string;
    requested: number;
}): SchedulingFailure {
    const {
        assignment,
        teacherFreeSlots,
        classFreeSlots,
        teacherName = 'o professor',
        className = 'a turma',
        subjectName = 'a disciplina',
        requested,
    } = opts;

    const suggestions: string[] = [];
    let reason: SchedulingFailure['reason'] = 'NO_AVAILABILITY';
    let details = `Não foi possível alocar todas as aulas de ${subjectName} da turma ${className}.`;

    if (teacherFreeSlots < requested && teacherFreeSlots <= classFreeSlots) {
        reason = 'TEACHER_LIMIT';
        details = `Não foi possível alocar todas as aulas de ${subjectName} da turma ${className}. ${teacherName} possui apenas ${teacherFreeSlots} período(s) disponível(is), mas são necessários ${requested}.`;
        suggestions.push('Liberar mais horários para o professor (reduzir bloqueios ND).');
        suggestions.push('Redistribuir a carga horária desta disciplina.');
        suggestions.push('Ajustar o limite diário do professor, se estiver muito restritivo.');
    } else if (classFreeSlots < requested) {
        reason = 'CLASS_LIMIT';
        details = `Não foi possível alocar todas as aulas de ${subjectName} da turma ${className}. A turma possui apenas ${classFreeSlots} período(s) livre(s), mas são necessários ${requested}.`;
        suggestions.push('Reduzir a carga horária total da turma ou liberar horários bloqueados.');
        suggestions.push('Ajustar restrições de tempo (ND) da turma.');
    } else {
        details = `Não foi possível alocar 1 aula de ${subjectName} da turma ${className} com ${teacherName}. Há conflito entre disponibilidade, agrupamento e horários já ocupados.`;
        suggestions.push('Revisar regras de agrupamento (máximo diário / consecutivas).');
        suggestions.push('Verificar aulas fixas que possam estar bloqueando slots.');
        suggestions.push('Liberar disponibilidade do professor ou da turma.');
    }

    return {
        teacherId: assignment.teacherId,
        classId: assignment.classId,
        subjectId: assignment.subjectId,
        reason,
        details,
        suggestions,
    };
}

export type RunGeneratorEngineOptions = {
    signal?: AbortSignal;
    /** A grade exibida pode ser melhorada sem transformar aulas geradas em aulas fixas. */
    previousLessons?: FixedLesson[];
    /** Quando > 0, cede ao event loop a cada N iterações (necessário para cancelar no fallback da main thread). */
    yieldEvery?: number;
};

export async function runGeneratorEngine(
    rawSetupData: SetupData,
    onProgress?: (progress: number, message: string) => void,
    options?: RunGeneratorEngineOptions
): Promise<{ fixedLessons: FixedLesson[]; failures: SchedulingFailure[] }> {
    const signal = options?.signal;
    const yieldEvery = options?.yieldEvery ?? 0;
    throwIfGeneratorAborted(signal);

    const data = ensureScheduleSlots(rawSetupData);

    // Pré-checagem barata: só aborta cedo em impossibilidade comprovada (evita ~15s inúteis).
    // NO_TEACHER sozinho não aborta — o motor ainda pode montar o restante da grade.
    if (onProgress) onProgress(3, 'Verificando viabilidade das restrições...');
    const preflight = runPreflightFeasibility(data);
    const capacityBlocked = preflight.failures.some(f =>
        f.reason === 'CLASS_LIMIT' || f.reason === 'TEACHER_LIMIT' || f.reason === 'NO_AVAILABILITY'
    );
    if (capacityBlocked) {
        if (onProgress) onProgress(100, 'Restrições impossíveis detectadas antes da geração.');
        return {
            fixedLessons: preflight.pinnedLessons,
            failures: preflight.failures,
        };
    }

    const originalDays = (data.weekConfig?.activeDays && data.weekConfig.activeDays.length > 0)
        ? data.weekConfig.activeDays
        : (data.schedule && data.schedule.length > 0 && data.schedule[0]?.day ? data.schedule.map(s => s.day) : ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta']);

    const slotsPerDay = (data.schedule && data.schedule[0]?.slots?.filter(s => s.type === 'AULA').length) ||
        data.weekConfig?.lessonsPerDayGlobal || 5;

    const failedAssignmentWeights: Record<string, number> = {};
    const nDays = originalDays.length;
    const dayIndex = new Map<string, number>(originalDays.map((day, index) => [day, index]));
    const teacherById = new Map(data.teachers.map(teacher => [teacher.id, teacher]));
    const classById = new Map(data.classes.map(classroom => [classroom.id, classroom]));
    const subjectById = new Map(data.subjects.map(subject => [subject.id, subject]));
    const teacherIdx = new Map<string, number>(data.teachers.map((teacher, index) => [teacher.id, index]));
    const classIdx = new Map<string, number>(data.classes.map((classroom, index) => [classroom.id, index]));
    const nTeachers = data.teachers.length;
    const nClasses = data.classes.length;

    const teacherNd = new Uint32Array(Math.max(1, nTeachers * nDays));
    const classNd = new Uint32Array(Math.max(1, nClasses * nDays));
    const teacherLimit = new Uint16Array(Math.max(1, nTeachers * nDays));

    data.teachers.forEach((teacher, ti) => {
        for (let dIdx = 0; dIdx < nDays; dIdx++) {
            const limit = teacher.dailyLimits?.[`${dIdx}`];
            teacherLimit[ti * nDays + dIdx] = limit !== undefined ? limit : slotsPerDay;
            for (let sIdx = 0; sIdx < slotsPerDay && sIdx < 31; sIdx++) {
                if (teacher.availability?.[`${dIdx}-${sIdx}`] === 'ND') {
                    teacherNd[ti * nDays + dIdx] |= 1 << sIdx;
                }
            }
        }
    });
    data.classes.forEach((classroom, ci) => {
        for (let dIdx = 0; dIdx < nDays; dIdx++) {
            for (let sIdx = 0; sIdx < slotsPerDay && sIdx < 31; sIdx++) {
                if (classroom.timeConstraints?.[`${dIdx}-${sIdx}`] === 'ND') {
                    classNd[ci * nDays + dIdx] |= 1 << sIdx;
                }
            }
        }
    });

    const availableDaysMemo = new Map<string, number>();
    const effectiveRuleMemo = new Map<string, GroupingRule>();

    const getGroupingRuleFor = (teacherId: string, classId: string, subjectId: string): GroupingRule => {
        const raw =
            normalizeGrouping(data.assignmentGroupings?.[`${teacherId}|${classId}|${subjectId}`]) ||
            normalizeGrouping(data.teacherGroupings?.[teacherId]) ||
            normalizeGrouping(data.generalGrouping) ||
            'Agrupar no máximo 2 aulas por dia SEGUIDAS';
        return parseGroupingRule(raw);
    };

    const getAvailableDaysCount = (teacherId: string, classId: string): number => {
        const key = `${teacherId}|${classId}`;
        const cached = availableDaysMemo.get(key);
        if (cached !== undefined) return cached;

        const ti = teacherIdx.get(teacherId);
        const ci = classIdx.get(classId);
        let viable = 0;
        if (ti !== undefined && ci !== undefined) {
            for (let dIdx = 0; dIdx < nDays; dIdx++) {
                if (teacherLimit[ti * nDays + dIdx] <= 0) continue;
                const blocked = teacherNd[ti * nDays + dIdx] | classNd[ci * nDays + dIdx];
                const allSlots = slotsPerDay >= 31 ? 0x7fffffff : (1 << slotsPerDay) - 1;
                if ((blocked & allSlots) !== allSlots) viable++;
            }
        }
        const count = Math.max(1, viable);
        availableDaysMemo.set(key, count);
        return count;
    };

    const getEffectiveGroupingRule = (teacherId: string, classId: string, subjectId: string): GroupingRule => {
        const key = `${teacherId}|${classId}|${subjectId}`;
        const cached = effectiveRuleMemo.get(key);
        if (cached) return cached;

        const baseRule = getGroupingRuleFor(teacherId, classId, subjectId);
        const classroom = classById.get(classId);
        const totalSubjectLessons = classroom?.lessonsPerSubject?.[subjectId] || 1;
        const availableDaysCount = getAvailableDaysCount(teacherId, classId);

        // Se o professor/turma só tem X dias disponíveis, a matéria PRECISA de pelo menos ceil(total / X) aulas por dia
        const minDailyNeeded = Math.ceil(totalSubjectLessons / availableDaysCount);
        const effectiveMaxDaily = Math.max(baseRule.maxDaily, minDailyNeeded);
        // Só quem cabe em no máximo 2 dias (Informática, Jurídico) pode passar de 2 tempos seguidos.
        const packedWindow = availableDaysCount <= 2 && minDailyNeeded > baseRule.maxConsecutive;
        const effectiveMaxConsecutive = packedWindow ? minDailyNeeded : baseRule.maxConsecutive;

        const rule = {
            maxDaily: effectiveMaxDaily,
            maxConsecutive: effectiveMaxConsecutive,
            allowConsecutive: baseRule.allowConsecutive || minDailyNeeded > 1,
            requireDouble: baseRule.requireDouble
        };
        effectiveRuleMemo.set(key, rule);
        return rule;
    };

    // Soft preferences (nunca bloqueiam alocação; só desempatam tentativas).
    const softOpts = data.groupingOptions || {
        minimizeMovement: true,
        clusterLessons: true,
        distributionType: 'consecutive' as const,
        doubleLessons: 'allowed' as const,
        maxWindows: 2,
        syncLunch: false,
    };
    const maxWindowsSoft = Number.isFinite(softOpts.maxWindows) ? Math.max(0, softOpts.maxWindows) : 2;

    const teacherAvailabilityAt = (teacherId: string, day: string, slotIndex: number): AvailabilityStatus | undefined => {
        const di = dayIndex.get(day);
        if (di === undefined) return undefined;
        return teacherById.get(teacherId)?.availability?.[`${di}-${slotIndex}`];
    };

    const calculateScore = (fixed: FixedLesson[], fails: SchedulingFailure[]) => {
        // Hard: falhas não alocadas. Cada failure já é 1 aula; não multiplicar pela carga semanal.
        // Uma aula de fora pesa mais do que vários desvios de agrupamento:
        // a busca prefere fechar a carga e só depois escolhe a grade mais limpa.
        let score = (data.classes.length * 100) - (fails.length * 1000000);
        score += fixed.length * 500;

        const teacherLessons: Record<string, FixedLesson[]> = {};
        const classDayLessons: Record<string, FixedLesson[]> = {};
        const classSubjectDayLessons: Record<string, FixedLesson[]> = {};
        const teacherClassDayLessons: Record<string, FixedLesson[]> = {};
        const teacherDayLoad: Record<string, number[]> = {};
        const classDayLoad: Record<string, number[]> = {};

        fixed.forEach(f => {
            const tKey = `${f.teacherId}|${f.day}`;
            const cdKey = `${f.classId}|${f.day}`;
            const csdKey = `${f.classId}|${f.day}|${f.subjectId}`;
            const tcKey = `${f.teacherId}|${f.classId}|${f.day}`;

            if (!teacherLessons[tKey]) teacherLessons[tKey] = [];
            if (!classDayLessons[cdKey]) classDayLessons[cdKey] = [];
            if (!classSubjectDayLessons[csdKey]) classSubjectDayLessons[csdKey] = [];
            if (!teacherClassDayLessons[tcKey]) teacherClassDayLessons[tcKey] = [];

            teacherLessons[tKey].push(f);
            classDayLessons[cdKey].push(f);
            classSubjectDayLessons[csdKey].push(f);
            teacherClassDayLessons[tcKey].push(f);

            if (!teacherDayLoad[f.teacherId]) teacherDayLoad[f.teacherId] = Array(nDays).fill(0);
            if (!classDayLoad[f.classId]) classDayLoad[f.classId] = Array(nDays).fill(0);
            const di = dayIndex.get(f.day);
            if (di !== undefined) {
                teacherDayLoad[f.teacherId][di]++;
                classDayLoad[f.classId][di]++;
            }

            // Soft: horários indesejados (IN) — disponíveis, mas preferimos evitar.
            if (teacherAvailabilityAt(f.teacherId, f.day, f.slotIndex) === 'IN') {
                score -= 350;
            }
        });

        // Soft: janelas (gaps) nos professores + respeito a maxWindows
        Object.values(teacherLessons).forEach(lessons => {
            lessons.sort((a, b) => a.slotIndex - b.slotIndex);
            let windows = 0;
            for (let i = 1; i < lessons.length; i++) {
                const gap = lessons[i].slotIndex - lessons[i - 1].slotIndex - 1;
                if (gap > 0) {
                    windows += gap;
                    score -= gap * 400;
                }
            }
            if (windows > maxWindowsSoft) {
                score -= (windows - maxWindowsSoft) * 600;
            }
        });

        // Soft: buracos na grade da turma (janelas entre a primeira e a última aula do dia)
        Object.values(classDayLessons).forEach(lessons => {
            if (lessons.length < 2) return;
            lessons.sort((a, b) => a.slotIndex - b.slotIndex);
            for (let i = 1; i < lessons.length; i++) {
                const gap = lessons[i].slotIndex - lessons[i - 1].slotIndex - 1;
                if (gap > 0) score -= gap * 250;
            }
        });

        // Soft: balancear carga ao longo da semana (turma e professor)
        const penalizeImbalance = (loads: number[], weight: number) => {
            const active = loads.filter(n => n > 0);
            if (active.length < 2) return;
            const max = Math.max(...loads);
            const min = Math.min(...active);
            if (max - min > 1) score -= (max - min - 1) * weight;
        };
        Object.values(teacherDayLoad).forEach(loads => penalizeImbalance(loads, 180));
        Object.values(classDayLoad).forEach(loads => penalizeImbalance(loads, 220));

        // Soft: sobrecarga consecutiva do professor (qualquer turma/disciplina)
        Object.values(teacherLessons).forEach(lessons => {
            const streak = getMaxConsecutiveStreak(lessons.map(l => l.slotIndex));
            if (streak > 3) score -= (streak - 3) * 300;
        });

        // Agrupamento pedagógico (já tratado como hard na colocação; score só reforça ranking)
        Object.entries(classSubjectDayLessons).forEach(([cKey, lessons]) => {
            if (lessons.length === 0) return;
            const [classId, , subjectId] = cKey.split('|');
            const rule = getEffectiveGroupingRule(lessons[0].teacherId, classId, subjectId);

            if (lessons.length > rule.maxDaily) {
                score -= (lessons.length - rule.maxDaily) * 60000;
            }

            const streak = getMaxConsecutiveStreak(lessons.map(l => l.slotIndex));

            if (streak > rule.maxConsecutive) {
                score -= (streak - rule.maxConsecutive) * 80000;
            }

            if (!rule.allowConsecutive && streak > 1) {
                score -= streak * 50000;
            }

            // Soft/cluster: bônus para blocos consecutivos quando permitido
            if (softOpts.clusterLessons !== false && rule.allowConsecutive && streak === lessons.length && lessons.length >= 2) {
                score += 200 * lessons.length;
            } else if (rule.allowConsecutive && rule.maxConsecutive === 2 && lessons.length === 2 && streak === 2) {
                score += 500;
            }
        });

        Object.entries(teacherClassDayLessons).forEach(([tcKey, lessons]) => {
            if (lessons.length > 2) {
                const [teacherId, classId] = tcKey.split('|');
                const streak = getMaxConsecutiveStreak(lessons.map(l => l.slotIndex));
                const maxAllowedConsec = lessons.reduce((max, l) => {
                    const r = getEffectiveGroupingRule(teacherId, classId, l.subjectId);
                    return Math.max(max, r.maxConsecutive);
                }, 2);
                if (streak > maxAllowedConsec) {
                    score -= (streak - maxAllowedConsec) * 70000;
                }
            }
        });

        // Soft: sair e voltar para a mesma sala no mesmo dia
        Object.values(teacherClassDayLessons).forEach(lessons => {
            if (lessons.length > 1) {
                lessons.sort((a, b) => a.slotIndex - b.slotIndex);
                for (let i = 1; i < lessons.length; i++) {
                    const gap = lessons[i].slotIndex - lessons[i - 1].slotIndex - 1;
                if (gap >= 2) score -= gap * 2000;
                else if (gap === 1) score -= 400;
                }
            }
        });

        // Soft: distribuição densa vs espalhada
        if (softOpts.distributionType === 'dense') {
            Object.values(classSubjectDayLessons).forEach(lessons => {
                if (lessons.length >= 2) score += 80;
            });
        } else if (softOpts.distributionType === 'random') {
            // leve ruído já vem da aleatorização das tentativas; não força padrão
        } else {
            // consecutive (default): favorece matéria espalhada em dias distintos
            const subjectDays = new Map<string, Set<string>>();
            fixed.forEach(f => {
                const key = `${f.classId}|${f.subjectId}`;
                if (!subjectDays.has(key)) subjectDays.set(key, new Set());
                subjectDays.get(key)!.add(f.day);
            });
            subjectDays.forEach((daysUsed, key) => {
                const [classId, subjectId] = key.split('|');
                const total = classById.get(classId)?.lessonsPerSubject?.[subjectId] || 0;
                if (total >= 3 && daysUsed.size >= Math.min(total, 3)) score += 120;
            });
        }

        return score;
    };

    const totalRequested = data.classes.reduce((sum, c) => sum + Object.values(c.lessonsPerSubject || {}).reduce((a, b) => a + b, 0), 0);
    const legacy = data.fixedLessons || [];
    const manual = legacy.filter(l => l.isManual);
    const pins = data.pinnedLessons?.length ? data.pinnedLessons : manual.length ? manual
        : data.status === 'Finalizado' || legacy.length >= Math.max(10, totalRequested * 0.8) ? [] : legacy;
    const initialFixed = pins.filter(l => classById.has(l.classId) && teacherById.has(l.teacherId) && subjectById.has(l.subjectId));
    const repair = (board: FixedLesson[], budget: number, missing?: SchedulingFailure[]) => repairClassReturns(
        data, board, originalDays, slotsPerDay, getEffectiveGroupingRule, initialFixed, budget, { signal, yieldEvery, missing }
    );
    const previous = options?.previousLessons;
    let incumbent: FixedLesson[] | undefined;
    if (previous?.length && softOpts.minimizeMovement !== false && reusableWeek(data, previous, originalDays, slotsPerDay, initialFixed)) {
        const byCell = new Map(initialFixed.map(l => [`${l.classId}|${l.day}|${l.slotIndex}`, l]));
        const prior = previous.map(({ isManual: _, ...l }) => byCell.get(`${l.classId}|${l.day}|${l.slotIndex}`) ?? l);
        onProgress?.(5, 'Verificando a continuidade da grade anterior...');
        incumbent = await repair(prior, 3500);
        throwIfGeneratorAborted(signal);
        if (!reusableWeek(data, incumbent, originalDays, slotsPerDay, initialFixed)) incumbent = undefined;
        if (incumbent && incumbent !== prior && classReturns(incumbent).length === 0 && !dailyGroupingIssues(incumbent, getEffectiveGroupingRule).size) {
            onProgress?.(100, 'Grade completa, sem retornos à mesma turma no dia.');
            return { fixedLessons: incumbent, failures: [] };
        }
    }

    const runAttempt = (seed?: FixedLesson[]): { fixedLessons: FixedLesson[]; failures: SchedulingFailure[]; score: number } => {
        let currentFixed: FixedLesson[] = seed
            ? seed.map(lesson => ({ ...lesson }))
            : initialFixed.map(lesson => ({ ...lesson }));
        const failures: SchedulingFailure[] = [];
        const assignments: Assignment[] = [];

        // 1. Coletar todas as atribuições obrigatórias
        data.teachers.forEach(teacher => {
            if (teacher.classAssignments) {
                Object.entries(teacher.classAssignments).forEach(([subjectId, classes]) => {
                    Object.entries(classes).forEach(([classId, status]) => {
                        if (status === 'OBRIGATORIAMENTE') {
                            const classroom = data.classes.find(c => c.id === classId);
                            if (classroom) {
                                if (!assignments.some(a => a.classId === classId && a.subjectId === subjectId)) {
                                    const rule = getEffectiveGroupingRule(teacher.id, classId, subjectId);
                                    assignments.push({
                                        teacherId: teacher.id,
                                        classId,
                                        subjectId,
                                        lessons: classroom.lessonsPerSubject?.[subjectId] || 0,
                                        grouping: normalizeGrouping(data.assignmentGroupings?.[`${teacher.id}|${classId}|${subjectId}`]) ||
                                            normalizeGrouping(data.teacherGroupings?.[teacher.id]) ||
                                            normalizeGrouping(data.generalGrouping) ||
                                            'Não Especificado',
                                        rule
                                    });
                                }
                            }
                        }
                    });
                });
            }
        });

        // 1.1 Coletar matérias de turmas sem atribuição OBRIGATÓRIA (PODERÁ) com balanceamento de carga docente
        data.classes.forEach(classroom => {
            Object.entries(classroom.lessonsPerSubject || {}).forEach(([subjectId, lessonCount]) => {
                if (lessonCount <= 0) return;
                const alreadyAssigned = assignments.some(a => a.classId === classroom.id && a.subjectId === subjectId);
                if (!alreadyAssigned) {
                    const eligibleTeachers = data.teachers.filter(t =>
                        t.classAssignments?.[subjectId]?.[classroom.id] === 'PODERÁ' ||
                        (t.subjects?.includes(subjectId) && t.classAssignments?.[subjectId]?.[classroom.id] !== 'NÃO')
                    );

                    if (eligibleTeachers.length > 0) {
                        // Equilibra a carga docente entre todos os professores aptos
                        const sortedEligibles = [...eligibleTeachers].sort((tA, tB) => {
                            const isPoderaA = tA.classAssignments?.[subjectId]?.[classroom.id] === 'PODERÁ' ? 1 : 0;
                            const isPoderaB = tB.classAssignments?.[subjectId]?.[classroom.id] === 'PODERÁ' ? 1 : 0;
                            if (isPoderaA !== isPoderaB) return isPoderaB - isPoderaA;

                            const loadA = assignments.filter(a => a.teacherId === tA.id).reduce((sum, a) => sum + a.lessons, 0);
                            const loadB = assignments.filter(a => a.teacherId === tB.id).reduce((sum, a) => sum + a.lessons, 0);
                            return loadA - loadB;
                        });

                        const minLoad = assignments.filter(a => a.teacherId === sortedEligibles[0].id).reduce((sum, a) => sum + a.lessons, 0);
                        const candidates = sortedEligibles.filter(t => {
                            const l = assignments.filter(a => a.teacherId === t.id).reduce((sum, a) => sum + a.lessons, 0);
                            return l <= minLoad + 2;
                        });

                        const chosenTeacher = candidates[Math.floor(Math.random() * candidates.length)];
                        const rule = getEffectiveGroupingRule(chosenTeacher.id, classroom.id, subjectId);
                        assignments.push({
                            teacherId: chosenTeacher.id,
                            classId: classroom.id,
                            subjectId,
                            lessons: lessonCount,
                            grouping: data.assignmentGroupings?.[`${chosenTeacher.id}|${classroom.id}|${subjectId}`] ||
                                data.teacherGroupings?.[chosenTeacher.id] ||
                                data.generalGrouping ||
                                'Não Especificado',
                            rule
                        });
                    } else {
                        const subjectName = subjectById.get(subjectId)?.name || 'disciplina';
                        failures.push({
                            teacherId: '',
                            classId: classroom.id,
                            subjectId,
                            reason: 'NO_TEACHER',
                            details: `Não há professor elegível para ${subjectName} na turma ${classroom.name}. São necessárias ${lessonCount} aula(s).`,
                            suggestions: [
                                'Atribua um professor como OBRIGATORIAMENTE ou PODERÁ para esta disciplina/turma.',
                                'Verifique se a disciplina está marcada como NÃO para todos os professores.',
                            ],
                        });
                    }
                }
            });
        });

        // Falhas estruturais (ex.: sem professor) devem sobreviver ao recálculo de failures no fim.
        const structuralFailures: SchedulingFailure[] = [...failures];

        // Professores sem folga (Informática e Jurídico: 2 dias, 5+5 primeiros tempos)
        // entram antes do restante, senão a grade fecha os únicos horários deles.
        if (!seed) {
        const openSlotsByTeacher = new Map<string, { di: number; slot: number }[]>();
        const teacherLoad = new Map<string, number>();
        for (const asg of assignments) {
            teacherLoad.set(asg.teacherId, (teacherLoad.get(asg.teacherId) || 0) + asg.lessons);
        }
        const tightOrder: { teacherId: string; slack: number; days: number }[] = [];
        for (const teacher of data.teachers) {
            const ti = teacherIdx.get(teacher.id);
            if (ti === undefined) continue;
            const open: { di: number; slot: number }[] = [];
            const daysWithRoom = new Set<number>();
            for (let di = 0; di < nDays; di++) {
                const limit = teacherLimit[ti * nDays + di];
                const nd = teacherNd[ti * nDays + di];
                let count = 0;
                for (let slot = 0; slot < slotsPerDay && count < limit; slot++) {
                    if (nd & (1 << slot)) continue;
                    open.push({ di, slot });
                    count++;
                }
                if (count > 0) daysWithRoom.add(di);
            }
            openSlotsByTeacher.set(teacher.id, open);
            const remaining = (teacherLoad.get(teacher.id) || 0) - currentFixed.filter(lesson => lesson.teacherId === teacher.id).length;
            const slack = open.length - remaining;
            const packsTwoDays = daysWithRoom.size > 0 && daysWithRoom.size <= 2 && remaining >= daysWithRoom.size * 4;
            if (remaining > 0 && open.length >= remaining && packsTwoDays) {
                tightOrder.push({ teacherId: teacher.id, slack, days: daysWithRoom.size });
            }
        }
        tightOrder.sort((a, b) => a.days - b.days || a.slack - b.slack);

        const classSlotKey = (classId: string, di: number, slot: number) => `${classId}|${di}|${slot}`;
        const takenClassSlots = new Set(currentFixed.map(lesson => {
            const di = dayIndex.get(lesson.day);
            return di === undefined ? '' : classSlotKey(lesson.classId, di, lesson.slotIndex);
        }));
        const takenTeacherSlots = new Set(currentFixed.map(lesson => {
            const di = dayIndex.get(lesson.day);
            return di === undefined ? '' : `${lesson.teacherId}|${di}|${lesson.slotIndex}`;
        }));

        for (const tight of tightOrder) {
            const open = openSlotsByTeacher.get(tight.teacherId) || [];
            const units: Assignment[] = [];
            for (const asg of assignments) {
                if (asg.teacherId !== tight.teacherId || asg.lessons <= 0) continue;
                const placed = currentFixed.filter(lesson =>
                    lesson.teacherId === asg.teacherId &&
                    lesson.classId === asg.classId &&
                    lesson.subjectId === asg.subjectId
                ).length;
                for (let n = placed; n < asg.lessons; n++) units.push(asg);
            }
            if (units.length === 0 || open.length === 0) continue;
            for (let i = units.length - 1; i > 0; i--) {
                const j = Math.floor(Math.random() * (i + 1));
                const swap = units[i];
                units[i] = units[j];
                units[j] = swap;
            }

            const edges: number[][] = units.map(unit => {
                const ci = classIdx.get(unit.classId);
                const list: number[] = [];
                for (let s = 0; s < open.length; s++) {
                    const spot = open[s];
                    if (takenTeacherSlots.has(`${tight.teacherId}|${spot.di}|${spot.slot}`)) continue;
                    if (takenClassSlots.has(classSlotKey(unit.classId, spot.di, spot.slot))) continue;
                    if (ci !== undefined && (classNd[ci * nDays + spot.di] & (1 << spot.slot))) continue;
                    list.push(s);
                }
                return list;
            });

            const matchUnitToSlot = (useRules: boolean): number[] => {
                const matchSlot = new Array<number>(open.length).fill(-1);
                const respects = (unit: Assignment, spotIndex: number): boolean => {
                    if (!useRules) return true;
                    const spot = open[spotIndex];
                    let mask = 1 << spot.slot;
                    for (let s = 0; s < open.length; s++) {
                        const matched = matchSlot[s];
                        if (matched < 0 || open[s].di !== spot.di) continue;
                        const other = units[matched];
                        if (other.classId === unit.classId && other.subjectId === unit.subjectId) {
                            mask |= 1 << open[s].slot;
                        }
                    }
                    if (popcount(mask) > unit.rule.maxDaily) return false;
                    const streak = maxStreakFromMask(mask, slotsPerDay);
                    if (streak > unit.rule.maxConsecutive) return false;
                    if (!unit.rule.allowConsecutive && streak > 1) return false;
                    return true;
                };
                const seen = new Array<boolean>(open.length);
                const unitMatched = new Array<boolean>(units.length).fill(false);
                const dfs = (unitIndex: number): boolean => {
                    for (const spotIndex of edges[unitIndex]) {
                        if (seen[spotIndex] || !respects(units[unitIndex], spotIndex)) continue;
                        seen[spotIndex] = true;
                        const previous = matchSlot[spotIndex];
                        if (previous < 0 || dfs(previous)) {
                            matchSlot[spotIndex] = unitIndex;
                            unitMatched[unitIndex] = true;
                            return true;
                        }
                    }
                    return false;
                };
                for (let unitIndex = 0; unitIndex < units.length; unitIndex++) {
                    if (unitMatched[unitIndex]) continue;
                    seen.fill(false);
                    dfs(unitIndex);
                }
                return matchSlot;
            };

            let matchSlot = matchUnitToSlot(true);
            if (matchSlot.filter(unitIndex => unitIndex >= 0).length < units.length) {
                matchSlot = matchUnitToSlot(false);
            }
            const usedUnits = new Set<number>();
            for (let s = 0; s < open.length; s++) {
                const unitIndex = matchSlot[s];
                if (unitIndex < 0 || usedUnits.has(unitIndex)) continue;
                usedUnits.add(unitIndex);
                const unit = units[unitIndex];
                const spot = open[s];
                currentFixed.push({
                    day: originalDays[spot.di],
                    slotIndex: spot.slot,
                    classId: unit.classId,
                    teacherId: unit.teacherId,
                    subjectId: unit.subjectId
                });
                takenClassSlots.add(classSlotKey(unit.classId, spot.di, spot.slot));
                takenTeacherSlots.add(`${unit.teacherId}|${spot.di}|${spot.slot}`);
            }
        }
        }

        // 2. Calcular Flexibilidade
        const teacherFlexibility: Record<string, number> = {};
        data.teachers.forEach(t => {
            const availCount = Object.values(t.availability || {}).filter(v => v === 'D' || v === 'IN').length;
            let totalRequestedAulas = 0;
            assignments.filter(a => a.teacherId === t.id).forEach(a => {
                totalRequestedAulas += a.lessons;
            });
            teacherFlexibility[t.id] = totalRequestedAulas > 0 ? availCount / totalRequestedAulas : 999;
        });

        // 3. Decompor em blocos respeitando as regras de agrupamento
        const blocks: Block[] = [];
        assignments.forEach(asg => {
            const alreadyFixed = currentFixed.filter(f =>
                f.teacherId === asg.teacherId &&
                f.classId === asg.classId &&
                f.subjectId === asg.subjectId
            ).length;

            let left = Math.max(0, asg.lessons - alreadyFixed);
            const rule = asg.rule;
            const gLower = asg.grouping.toLowerCase();

            // 3.1 Particionamento explícito pedagógico solicitado na configuração (ex: 2-1-1, 3-2, 2-2-1)
            let explicitPartition: number[] | null = null;
            if (gLower.includes('2-1-1-1')) {
                explicitPartition = [2, 1, 1, 1];
            } else if (gLower.includes('2-1-1')) {
                explicitPartition = [2, 1, 1];
            } else if (gLower.includes('2-2-1')) {
                explicitPartition = [2, 2, 1];
            } else if (gLower.includes('3-2')) {
                explicitPartition = [3, 2];
            } else if (gLower.includes('2-1')) {
                explicitPartition = [2, 1];
            } else if (gLower.includes('3-1')) {
                explicitPartition = [3, 1];
            }

            if (explicitPartition && rule.allowConsecutive) {
                const isConsecutiveBlock = (size: number) => {
                    if (size === 1) return false;
                    if (gLower.includes('intercalad') || gLower.includes('livre')) return false;
                    return true;
                };

                let remainingLeft = left;
                for (const blockSize of explicitPartition) {
                    if (remainingLeft >= blockSize) {
                        blocks.push({
                            assignment: asg,
                            size: blockSize,
                            consecutive: isConsecutiveBlock(blockSize)
                        });
                        remainingLeft -= blockSize;
                    }
                }
                while (remainingLeft > 0) {
                    blocks.push({ assignment: asg, size: 1, consecutive: false });
                    remainingLeft--;
                }
                return;
            }

            // Se a regra não permite aulas seguidas (ex: intercaladas ou no máximo 1 por dia)
            if (!rule.allowConsecutive || rule.maxConsecutive === 1) {
                while (left > 0) {
                    blocks.push({ assignment: asg, size: 1, consecutive: false });
                    left--;
                }
                return;
            }

            // Se a regra permite triplas (ex: 3-2 seguidas ou aulas triplas)
            if (rule.maxConsecutive >= 3 && (gLower.includes('tripla') || gLower.includes('3-2') || gLower.includes('3 aulas por dia seguidas') || gLower.includes('3 aulas seguidas'))) {
                if (left >= 3) {
                    blocks.push({ assignment: asg, size: 3, consecutive: true });
                    left -= 3;
                }
            }

            // Se a regra permite quádruplas
            if (rule.maxConsecutive >= 4 && (gLower.includes('4 aulas seguidas') || gLower.includes('4 aulas no mesmo dia'))) {
                if (left >= 4) {
                    blocks.push({ assignment: asg, size: 4, consecutive: true });
                    left -= 4;
                }
            }

            // Padrão: Blocos de 2 (aulas duplas)
            let safety = 0;
            while (left >= 2 && safety < 100) {
                blocks.push({ assignment: asg, size: 2, consecutive: true });
                left -= 2;
                safety++;
            }

            // Restantes como avulsas (size 1)
            let safetySingle = 0;
            while (left > 0 && safetySingle < 100) {
                blocks.push({ assignment: asg, size: 1, consecutive: false });
                left--;
                safetySingle++;
            }
        });

        const classMask = new Uint32Array(Math.max(1, nClasses * nDays));
        const teacherMask = new Uint32Array(Math.max(1, nTeachers * nDays));
        const subjectMask = new Map<string, number>();
        const teacherClassMask = new Map<string, number>();
        const classOcc = new Array<FixedLesson | undefined>(Math.max(1, nClasses * nDays * slotsPerDay));
        const teacherOcc = new Array<FixedLesson | undefined>(Math.max(1, nTeachers * nDays * slotsPerDay));
        const cOff = (ci: number, di: number) => ci * nDays + di;
        const tOff = (ti: number, di: number) => ti * nDays + di;
        const cPos = (ci: number, di: number, slot: number) => (ci * nDays + di) * slotsPerDay + slot;
        const tPos = (ti: number, di: number, slot: number) => (ti * nDays + di) * slotsPerDay + slot;

        const tcLimits = new Map<string, { maxDaily: number; maxStreak: number }>();
        const teacherClassTotals = new Map<string, number>();
        for (const asg of assignments) {
            const totalKey = `${asg.teacherId}|${asg.classId}`;
            teacherClassTotals.set(totalKey, (teacherClassTotals.get(totalKey) || 0) + asg.lessons);
        }
        for (const asg of assignments) {
            const days = getAvailableDaysCount(asg.teacherId, asg.classId);
            const minDaily = Math.ceil((teacherClassTotals.get(`${asg.teacherId}|${asg.classId}`) || 0) / days);
            const packedClass = days <= 2 && minDaily > asg.rule.maxConsecutive;
            tcLimits.set(`${asg.teacherId}|${asg.classId}|${asg.subjectId}`, {
                maxDaily: Math.max(asg.rule.maxDaily, minDaily),
                maxStreak: packedClass ? minDaily : asg.rule.maxConsecutive
            });
        }
        // BIO no máximo 1 por dia não impede a CIÊNCIAS da mesma turma no mesmo dia.
        // O limite de cada disciplina continua valendo para ela. Juntas, vale o maior limite.
        const teacherClassWide = new Map<string, { maxDaily: number; maxStreak: number }>();
        for (const [key, limit] of tcLimits) {
            const parts = key.split('|');
            const wideKey = `${parts[0]}|${parts[1]}`;
            const prev = teacherClassWide.get(wideKey);
            if (!prev) teacherClassWide.set(wideKey, { maxDaily: limit.maxDaily, maxStreak: limit.maxStreak });
            else {
                prev.maxDaily = Math.max(prev.maxDaily, limit.maxDaily);
                prev.maxStreak = Math.max(prev.maxStreak, limit.maxStreak);
            }
        }

        const respectsGrouping = (
            teacherId: string,
            classId: string,
            subjectId: string,
            day: string,
            slot: number,
            ignore: FixedLesson[],
            relaxCrossSubject = false
        ): boolean => {
            const rule = getEffectiveGroupingRule(teacherId, classId, subjectId);
            const tc = tcLimits.get(`${teacherId}|${classId}|${subjectId}`);
            const subjectSlots = [slot];
            const teacherSlots = [slot];
            for (const lesson of currentFixed) {
                if (ignore.includes(lesson) || lesson.day !== day || lesson.classId !== classId || lesson.slotIndex < 0) continue;
                if (lesson.subjectId === subjectId) subjectSlots.push(lesson.slotIndex);
                if (lesson.teacherId === teacherId) teacherSlots.push(lesson.slotIndex);
            }
            const subjectStreak = getMaxConsecutiveStreak(subjectSlots);
            const teacherStreak = getMaxConsecutiveStreak(teacherSlots);
            if (subjectSlots.length > rule.maxDaily || subjectStreak > rule.maxConsecutive) return false;
            if (!rule.allowConsecutive && subjectStreak > 1) return false;
            const limit = relaxCrossSubject ? teacherClassWide.get(`${teacherId}|${classId}`) : tc;
            if (limit) {
                if (teacherSlots.length > limit.maxDaily || teacherStreak > limit.maxStreak) return false;
            } else if (teacherStreak > rule.maxConsecutive) {
                return false;
            }
            return true;
        };

        const clearBoard = () => {
            classMask.fill(0);
            teacherMask.fill(0);
            subjectMask.clear();
            teacherClassMask.clear();
            classOcc.fill(undefined);
            teacherOcc.fill(undefined);
        };

        const placeLesson = (lesson: FixedLesson) => {
            const di = dayIndex.get(lesson.day);
            if (di === undefined || lesson.slotIndex < 0 || lesson.slotIndex >= slotsPerDay) return;
            const ci = classIdx.get(lesson.classId);
            const ti = teacherIdx.get(lesson.teacherId);
            if (ci === undefined || ti === undefined) return;
            const bit = 1 << lesson.slotIndex;
            classMask[cOff(ci, di)] |= bit;
            teacherMask[tOff(ti, di)] |= bit;
            const sKey = `${lesson.classId}|${lesson.subjectId}|${di}`;
            subjectMask.set(sKey, (subjectMask.get(sKey) || 0) | bit);
            const tcKey = `${lesson.teacherId}|${lesson.classId}|${di}`;
            teacherClassMask.set(tcKey, (teacherClassMask.get(tcKey) || 0) | bit);
            classOcc[cPos(ci, di, lesson.slotIndex)] = lesson;
            teacherOcc[tPos(ti, di, lesson.slotIndex)] = lesson;
        };

        const removeLesson = (lesson: FixedLesson) => {
            const di = dayIndex.get(lesson.day);
            if (di === undefined || lesson.slotIndex < 0 || lesson.slotIndex >= slotsPerDay) return;
            const ci = classIdx.get(lesson.classId);
            const ti = teacherIdx.get(lesson.teacherId);
            if (ci === undefined || ti === undefined) return;
            const bit = ~(1 << lesson.slotIndex);
            classMask[cOff(ci, di)] &= bit;
            teacherMask[tOff(ti, di)] &= bit;
            const sKey = `${lesson.classId}|${lesson.subjectId}|${di}`;
            subjectMask.set(sKey, (subjectMask.get(sKey) || 0) & bit);
            const tcKey = `${lesson.teacherId}|${lesson.classId}|${di}`;
            teacherClassMask.set(tcKey, (teacherClassMask.get(tcKey) || 0) & bit);
            const classPos = cPos(ci, di, lesson.slotIndex);
            if (classOcc[classPos] === lesson) classOcc[classPos] = undefined;
            const teacherPos = tPos(ti, di, lesson.slotIndex);
            if (teacherOcc[teacherPos] === lesson) teacherOcc[teacherPos] = undefined;
        };

        const rebuildBoard = () => {
            clearBoard();
            for (const lesson of currentFixed) placeLesson(lesson);
        };

        for (const lesson of currentFixed) placeLesson(lesson);
        const pinnedSlots = new Set(initialFixed.map(lesson => `${lesson.classId}|${lesson.day}|${lesson.slotIndex}`));
        if (seed) {
            for (const lesson of currentFixed) {
                if (lesson.isManual) pinnedSlots.add(`${lesson.classId}|${lesson.day}|${lesson.slotIndex}`);
            }
        }

        const fitsBlock = (block: Block, di: number, start: number): boolean => {
            const { teacherId, classId, subjectId, rule } = block.assignment;
            const ci = classIdx.get(classId);
            const ti = teacherIdx.get(teacherId);
            if (ci === undefined || ti === undefined) return false;
            const ndT = teacherNd[tOff(ti, di)];
            const ndC = classNd[cOff(ci, di)];
            let cMask = classMask[cOff(ci, di)];
            let tMask = teacherMask[tOff(ti, di)];
            let sMask = subjectMask.get(`${classId}|${subjectId}|${di}`) || 0;
            let tcMask = teacherClassMask.get(`${teacherId}|${classId}|${di}`) || 0;
            for (let s = 0; s < block.size; s++) {
                const bit = 1 << (start + s);
                if ((cMask & bit) || (tMask & bit) || (ndT & bit) || (ndC & bit)) return false;
                cMask |= bit;
                tMask |= bit;
                sMask |= bit;
                tcMask |= bit;
            }
            if (popcount(teacherMask[tOff(ti, di)]) + block.size > teacherLimit[tOff(ti, di)]) return false;
            if (popcount(sMask) > rule.maxDaily) return false;
            const streak = maxStreakFromMask(sMask, slotsPerDay);
            if (streak > rule.maxConsecutive) return false;
            if (!rule.allowConsecutive && streak > 1) return false;
            const tcLim = tcLimits.get(`${teacherId}|${classId}|${subjectId}`);
            if (tcLim) {
                if (popcount(tcMask) > tcLim.maxDaily) return false;
                if (maxStreakFromMask(tcMask, slotsPerDay) > tcLim.maxStreak) return false;
            }
            return true;
        };

        const countDomain = (block: Block, cap: number): number => {
            let count = 0;
            const maxStart = slotsPerDay - block.size;
            for (let di = 0; di < nDays; di++) {
                for (let start = 0; start <= maxStart; start++) {
                    if (!fitsBlock(block, di, start)) continue;
                    count++;
                    if (count > cap) return count;
                }
            }
            return count;
        };

        const orderedDays = (block: Block): number[] => {
            const ti = teacherIdx.get(block.assignment.teacherId);
            const ci = classIdx.get(block.assignment.classId);
            const ranked: { di: number; score: number }[] = [];
            for (let di = 0; di < nDays; di++) {
                let score = Math.random() * 0.8;
                if (ti !== undefined && teacherMask[tOff(ti, di)]) score += 6;
                const subjectDayMask = subjectMask.get(`${block.assignment.classId}|${block.assignment.subjectId}|${di}`) || 0;
                if (subjectDayMask) {
                    // consecutive/default: espalha matéria; dense: concentra no mesmo dia
                    score += softOpts.distributionType === 'dense' ? 2.5 : -1.5;
                }
                // Soft balance: preferir dias com menos carga na turma/professor
                if (ci !== undefined) score -= popcount(classMask[cOff(ci, di)]) * 0.35;
                if (ti !== undefined) score -= popcount(teacherMask[tOff(ti, di)]) * 0.25;
                ranked.push({ di, score });
            }
            ranked.sort((a, b) => b.score - a.score);
            return ranked.map(item => item.di);
        };

        const orderedStarts = (block: Block, di: number): number[] => {
            const ti = teacherIdx.get(block.assignment.teacherId);
            const ci = classIdx.get(block.assignment.classId);
            const teacher = teacherById.get(block.assignment.teacherId);
            const tMask = ti !== undefined ? teacherMask[tOff(ti, di)] : 0;
            const cMask = ci !== undefined ? classMask[cOff(ci, di)] : 0;
            let minS = 99;
            let maxS = -1;
            for (let s = 0; s < slotsPerDay; s++) {
                if (tMask & (1 << s)) {
                    if (s < minS) minS = s;
                    if (s > maxS) maxS = s;
                }
            }
            const ranked: { start: number; score: number }[] = [];
            for (let start = 0; start <= slotsPerDay - block.size; start++) {
                const touchesTeacher = (start > 0 && (tMask & (1 << (start - 1)))) || (tMask & (1 << (start + block.size)));
                const touchesClass = (start > 0 && (cMask & (1 << (start - 1)))) || (cMask & (1 << (start + block.size)));
                let score = (touchesTeacher ? 2 : 0) + (touchesClass ? 1 : 0);
                const end = start + block.size - 1;
                if (tMask && start >= minS && end <= maxS) score += 4;

                // Soft: preferir D; evitar IN; ND já é hard via teacherNd/fitsBlock
                let inCount = 0;
                for (let s = start; s <= end; s++) {
                    const status = teacher?.availability?.[`${di}-${s}`];
                    if (status === 'IN') inCount++;
                    else if (status === 'D' || status === undefined) score += 0.35;
                }
                score -= inCount * 1.8;

                // Soft: clusterLessons empurra bloco para colar no mesmo subject no dia
                if (softOpts.clusterLessons !== false) {
                    const subjectBit = subjectMask.get(`${block.assignment.classId}|${block.assignment.subjectId}|${di}`) || 0;
                    if ((start > 0 && (subjectBit & (1 << (start - 1)))) || (subjectBit & (1 << (start + block.size)))) {
                        score += 1.5;
                    }
                }

                score -= start * 0.05;
                score += Math.random() * 0.25;
                ranked.push({ start, score });
            }
            ranked.sort((a, b) => b.score - a.score);
            return ranked.map(item => item.start);
        };

        const commitBlock = (block: Block, day: string, start: number, list: FixedLesson[]): FixedLesson[] => {
            const next = list.slice();
            for (let s = 0; s < block.size; s++) {
                const lesson: FixedLesson = {
                    day,
                    slotIndex: start + s,
                    classId: block.assignment.classId,
                    teacherId: block.assignment.teacherId,
                    subjectId: block.assignment.subjectId
                };
                next.push(lesson);
                placeLesson(lesson);
            }
            return next;
        };

        const restoreBoardFrom = (list: FixedLesson[]) => {
            clearBoard();
            for (const lesson of list) placeLesson(lesson);
        };

        // A segunda aula da mesma turma, no mesmo dia, só entra colada na primeira.
        // Se o tempo ao lado não existe, ela vai para outro dia. O intervalo longo
        // fica só para quando não há mais nenhum horário legal.
        const touchesSameClass = (block: Block, di: number, start: number) => {
            const mask = teacherClassMask.get(`${block.assignment.teacherId}|${block.assignment.classId}|${di}`) || 0;
            if (!mask) return true;
            if (start > 0 && (mask & (1 << (start - 1)))) return true;
            return (mask & (1 << (start + block.size))) !== 0;
        };

        // 0 = dia livre ou colado na turma. Acima disso é o intervalo até a aula mais próxima.
        const classGapDistance = (teacherId: string, classId: string, di: number, slot: number, ignoreSlot = -1) => {
            let mask = teacherClassMask.get(`${teacherId}|${classId}|${di}`) || 0;
            if (ignoreSlot >= 0) mask &= ~(1 << ignoreSlot);
            if (!mask) return 0;
            if (slot > 0 && (mask & (1 << (slot - 1)))) return 0;
            if (mask & (1 << (slot + 1))) return 0;
            let best = slotsPerDay;
            for (let s = 0; s < slotsPerDay; s++) {
                if ((mask & (1 << s)) === 0) continue;
                const dist = Math.abs(slot - s) - 1;
                if (dist < best) best = dist;
            }
            return best;
        };

        // Coloca o bloco no primeiro dia em que o professor já está na escola e o slot fecha janela.
        // Com intervalo permitido, esgota antes os dias livres e os tempos colados.
        const tryPlace = (block: Block, depth: number = 0, currentList: FixedLesson[], allowClassGap = false): FixedLesson[] | null => {
            const days = orderedDays(block);
            const gapPasses = allowClassGap ? [false, true] : [false];

            for (const gapsOk of gapPasses) {
            for (const di of days) {
                const day = originalDays[di];
                let starts = orderedStarts(block, di);
                if (gapsOk) {
                    starts = starts.slice().sort((a, b) =>
                        classGapDistance(block.assignment.teacherId, block.assignment.classId, di, a)
                        - classGapDistance(block.assignment.teacherId, block.assignment.classId, di, b)
                    );
                }
                let swapAttempts = 0;
                const ci = classIdx.get(block.assignment.classId);
                const ti = teacherIdx.get(block.assignment.teacherId);

                for (const start of starts) {
                    if (!gapsOk && !touchesSameClass(block, di, start)) continue;
                    if (fitsBlock(block, di, start)) {
                        return commitBlock(block, day, start, currentList);
                    }

                    if (depth !== 0 || swapAttempts >= 2 || ci === undefined || ti === undefined) continue;

                    const conflictingLessons: FixedLesson[] = [];
                    const seen = new Set<FixedLesson>();
                    let canAttemptSwap = true;
                    for (let s = 0; s < block.size; s++) {
                        const slot = start + s;
                        const bit = 1 << slot;
                        if ((teacherNd[tOff(ti, di)] & bit) || (classNd[cOff(ci, di)] & bit)) {
                            canAttemptSwap = false;
                            break;
                        }
                        const hits = [classOcc[cPos(ci, di, slot)], teacherOcc[tPos(ti, di, slot)]];
                        for (const hit of hits) {
                            if (!hit || seen.has(hit)) continue;
                            if (pinnedSlots.has(`${hit.classId}|${hit.day}|${hit.slotIndex}`)) {
                                canAttemptSwap = false;
                                break;
                            }
                            seen.add(hit);
                            conflictingLessons.push(hit);
                        }
                        if (!canAttemptSwap) break;
                    }

                    if (!canAttemptSwap || conflictingLessons.length === 0 || conflictingLessons.length > 2) continue;

                    swapAttempts++;
                    for (const lesson of conflictingLessons) removeLesson(lesson);
                    let tempList = currentList.filter(item => !seen.has(item));
                    if (fitsBlock(block, di, start)) {
                        tempList = commitBlock(block, day, start, tempList);
                        let successfullyRelocated = true;
                        for (const displaced of conflictingLessons) {
                            const displacedBlock: Block = {
                                assignment: {
                                    teacherId: displaced.teacherId,
                                    classId: displaced.classId,
                                    subjectId: displaced.subjectId,
                                    lessons: 1,
                                    grouping: '1 aula',
                                    rule: getEffectiveGroupingRule(displaced.teacherId, displaced.classId, displaced.subjectId)
                                },
                                size: 1,
                                consecutive: false
                            };
                            const relocatedResult = tryPlace(displacedBlock, depth + 1, tempList);
                            if (relocatedResult) tempList = relocatedResult;
                            else {
                                successfullyRelocated = false;
                                break;
                            }
                        }
                        if (successfullyRelocated) return tempList;
                    }
                    restoreBoardFrom(currentList);
                }
            }
            }

            return null;
        };

        // Alocação dos blocos com divisão adaptativa caso blocos agrupados não caibam inteiros
        const tryPlaceBlockWithFallback = (b: Block, list: FixedLesson[]): FixedLesson[] | null => {
            // 1. Tenta colocar o bloco com seu tamanho original
            const res = tryPlace(b, 0, list, false);
            if (res) return res;

            // 2. Se for bloco maior que 1 e não couber agrupado (ex: slots ímpares no dia ou restrições de horários),
            // divide em sub-blocos ou aulas individuais para garantir 100% da carga horária!
            if (b.size > 1 && !b.assignment.rule.requireDouble) {
                const subSize1 = Math.floor(b.size / 2);
                const subSize2 = b.size - subSize1;

                const subBlock1: Block = {
                    assignment: b.assignment,
                    size: subSize1,
                    consecutive: subSize1 > 1 && b.consecutive
                };
                const subBlock2: Block = {
                    assignment: b.assignment,
                    size: subSize2,
                    consecutive: subSize2 > 1 && b.consecutive
                };

                const res1 = tryPlaceBlockWithFallback(subBlock1, list);
                if (res1) {
                    const res2 = tryPlaceBlockWithFallback(subBlock2, res1);
                    if (res2) return res2;
                }
                restoreBoardFrom(list);
            }

            return null;
        };

        if (!seed) {
        const rankedBlocks = blocks.map(block => ({
            block,
            weight: failedAssignmentWeights[`${block.assignment.teacherId}|${block.assignment.classId}|${block.assignment.subjectId}`] || 0,
            domain: countDomain(block, 100000),
            flex: (teacherFlexibility[block.assignment.teacherId] || 999) + Math.random() * 0.5
        }));
        rankedBlocks.sort((a, b) => {
            if (a.weight !== b.weight) return b.weight - a.weight;
            if (a.domain !== b.domain) return a.domain - b.domain;
            if (a.block.size !== b.block.size) return b.block.size - a.block.size;
            return a.flex - b.flex;
        });

        const unplacedBlocks: Block[] = [];
        for (const item of rankedBlocks) {
            const resultList = tryPlaceBlockWithFallback(item.block, currentFixed);
            if (resultList) currentFixed = resultList;
            else unplacedBlocks.push(item.block);
        }

        // 4. RESCUE PASS (Fase de Resgate de Aulas com Cadeia de Ejeção Augmenting Path)
        // Garante que NENHUM professor fique sem carga horária se houver slots válidos na grade escolar
        // Helper para verificar se um professor pode assumir um slot em uma turma
            const canTeacherTakeSlotInClass = (
                lesson: FixedLesson,
                targetDay: string,
                targetSlot: number,
                ignoreLesson?: FixedLesson,
                relaxSoftRules: boolean = false
            ): boolean => {
                const di = dayIndex.get(targetDay);
                if (di === undefined || targetSlot < 0 || targetSlot >= slotsPerDay) return false;
                const ci = classIdx.get(lesson.classId);
                const ti = teacherIdx.get(lesson.teacherId);
                if (ci === undefined || ti === undefined) return false;

                const bit = 1 << targetSlot;
                if ((classNd[cOff(ci, di)] & bit) || (teacherNd[tOff(ti, di)] & bit)) return false;

                if (pinnedSlots.has(`${lesson.classId}|${targetDay}|${targetSlot}`)) return false;
                const occupant = classOcc[cPos(ci, di, targetSlot)];

                const releases: FixedLesson[] = [];
                if (ignoreLesson && ignoreLesson.slotIndex >= 0) releases.push(ignoreLesson);
                if (occupant && occupant !== ignoreLesson) releases.push(occupant);
                for (const released of releases) removeLesson(released);

                let ok = true;
                const teacherHit = teacherOcc[tPos(ti, di, targetSlot)];
                if (teacherHit) ok = false;
                if (ok && lesson.day !== targetDay && popcount(teacherMask[tOff(ti, di)]) >= teacherLimit[tOff(ti, di)]) {
                    ok = false;
                }
                if (ok && !relaxSoftRules) {
                    ok = fitsBlock({
                        assignment: {
                            teacherId: lesson.teacherId,
                            classId: lesson.classId,
                            subjectId: lesson.subjectId,
                            lessons: 1,
                            grouping: '1 aula',
                            rule: getEffectiveGroupingRule(lesson.teacherId, lesson.classId, lesson.subjectId)
                        },
                        size: 1,
                        consecutive: false
                    }, di, targetSlot);
                }
                if (ok && !respectsGrouping(lesson.teacherId, lesson.classId, lesson.subjectId, targetDay, targetSlot, releases.concat(lesson))) {
                    ok = false;
                }

                for (const released of releases) placeLesson(released);
                return ok;
            };

            interface ChainNode {
                lesson: FixedLesson;
                targetDay: string;
                targetSlot: number;
                parent: ChainNode | null;
                displacedLesson: FixedLesson | null;
            }

            // Cadeia de Ejeção Intra-Turma (Augmenting Path BFS)
            const tryIntraClassEjectionChain = (
                lessonToPlace: FixedLesson,
                maxDepth: number = 5,
                relaxSoftRules: boolean = false
            ): boolean => {
                // O horário de origem não conta como sucesso: devolver a aula para lá
                // deixa o professor preso e a turma de destino continua com o buraco.
                const forbidSlot = lessonToPlace.slotIndex >= 0 ? `${lessonToPlace.day}|${lessonToPlace.slotIndex}` : '';
                const classId = lessonToPlace.classId;
                const ci = classIdx.get(classId);
                if (ci === undefined) return false;

                const runPass = (allowSeparated: boolean): boolean => {
                    const queue: ChainNode[] = [];
                    const visitedSlots = new Set<string>();
                    const empties: { day: string; slot: number; rank: number }[] = [];

                    for (const day of originalDays) {
                        for (let slot = 0; slot < slotsPerDay; slot++) {
                            if (!canTeacherTakeSlotInClass(lessonToPlace, day, slot, undefined, relaxSoftRules)) continue;
                            const di = dayIndex.get(day)!;
                            const dist = classGapDistance(lessonToPlace.teacherId, lessonToPlace.classId, di, slot);
                            if (dist > 0 && !allowSeparated) continue;
                            const mask = teacherClassMask.get(`${lessonToPlace.teacherId}|${lessonToPlace.classId}|${di}`) || 0;
                            const occ = classOcc[cPos(ci, di, slot)];
                            if (!occ) {
                                if (`${day}|${slot}` === forbidSlot) continue;
                                const rank = dist === 0 ? (mask ? 0 : 1) : 2 + dist;
                                empties.push({ day, slot, rank });
                            } else if (!initialFixed.some(fl => fl.day === day && fl.slotIndex === slot && fl.classId === classId)) {
                                visitedSlots.add(`${day}|${slot}`);
                                queue.push({
                                    lesson: lessonToPlace,
                                    targetDay: day,
                                    targetSlot: slot,
                                    parent: null,
                                    displacedLesson: occ
                                });
                            }
                        }
                    }

                    empties.sort((a, b) => a.rank - b.rank);
                    if (empties.length > 0) {
                        const hit = empties[0];
                        const placed: FixedLesson = { ...lessonToPlace, day: hit.day, slotIndex: hit.slot };
                        currentFixed.push(placed);
                        placeLesson(placed);
                        return true;
                    }

                    while (queue.length > 0) {
                        const node = queue.shift()!;

                        let depth = 1;
                        let cur: ChainNode | null = node;
                        while (cur.parent) { depth++; cur = cur.parent; }
                        if (depth >= maxDepth) continue;

                        const displaced = node.displacedLesson!;

                        for (const candDay of originalDays) {
                            for (let candSlot = 0; candSlot < slotsPerDay; candSlot++) {
                                const slotKey = `${candDay}|${candSlot}`;
                                if (visitedSlots.has(slotKey)) continue;

                                if (canTeacherTakeSlotInClass(displaced, candDay, candSlot, displaced, relaxSoftRules)) {
                                    const candDi = dayIndex.get(candDay)!;
                                    const ignoreSlot = displaced.day === candDay ? displaced.slotIndex : -1;
                                    if (!allowSeparated && classGapDistance(displaced.teacherId, displaced.classId, candDi, candSlot, ignoreSlot) > 0) continue;
                                    const nextOcc = classOcc[cPos(ci, candDi, candSlot)];
                                    if (!nextOcc) {
                                        displaced.day = candDay;
                                        displaced.slotIndex = candSlot;

                                        let step: ChainNode | null = node;
                                        while (step) {
                                            if (step.parent) {
                                                step.parent.displacedLesson!.day = step.targetDay;
                                                step.parent.displacedLesson!.slotIndex = step.targetSlot;
                                            } else {
                                                currentFixed.push({
                                                    ...step.lesson,
                                                    day: step.targetDay,
                                                    slotIndex: step.targetSlot
                                                });
                                            }
                                            step = step.parent;
                                        }
                                        rebuildBoard();
                                        return true;
                                    } else {
                                        if (!initialFixed.some(fl => fl.day === candDay && fl.slotIndex === candSlot && fl.classId === classId)) {
                                            visitedSlots.add(slotKey);
                                            queue.push({
                                                lesson: displaced,
                                                targetDay: candDay,
                                                targetSlot: candSlot,
                                                parent: node,
                                                displacedLesson: nextOcc
                                            });
                                        }
                                    }
                                }
                            }
                        }
                    }

                    return false;
                };

                if (runPass(false)) return true;
                if (relaxSoftRules) return runPass(true);
                return false;
            };

            // Realocação Inter-Turmas (libera professor ocupado em outra turma)
            const tryInterClassRelocation = (lessonToPlace: FixedLesson): boolean => {
                const teacher = data.teachers.find(t => t.id === lessonToPlace.teacherId);
                const classroom = data.classes.find(c => c.id === lessonToPlace.classId);
                if (!teacher || !classroom) return false;

                for (const day of originalDays) {
                    const dIdx = originalDays.indexOf(day);
                    if (teacher.dailyLimits?.[`${dIdx}`] !== undefined &&
                        currentFixed.filter(o => o.day === day && o.teacherId === lessonToPlace.teacherId).length >= teacher.dailyLimits[`${dIdx}`]) {
                        continue;
                    }

                    for (let slotIndex = 0; slotIndex < slotsPerDay; slotIndex++) {
                        if (teacher.availability?.[`${dIdx}-${slotIndex}`] === 'ND') continue;
                        if (classroom.timeConstraints?.[`${dIdx}-${slotIndex}`] === 'ND') continue;

                        const busyLesson = currentFixed.find(o =>
                            o.day === day && o.slotIndex === slotIndex &&
                            o.teacherId === lessonToPlace.teacherId &&
                            o.classId !== lessonToPlace.classId
                        );

                        if (!busyLesson) continue;
                        if (initialFixed.some(fl => fl.day === day && fl.slotIndex === slotIndex && fl.classId === busyLesson.classId)) continue;

                        // TRANSAÇÃO ATÔMICA COM SNAPSHOT: impede criação de aulas duplicadas ou fantasmas
                        const snapshot = currentFixed.map(l => ({ ...l }));

                        // Remove a aula ocupada da outra turma
                        const bIdx = currentFixed.findIndex(o =>
                            o.day === day && o.slotIndex === slotIndex &&
                            o.classId === busyLesson.classId && o.teacherId === busyLesson.teacherId
                        );
                        if (bIdx >= 0) {
                            const removed = currentFixed[bIdx];
                            currentFixed.splice(bIdx, 1);
                            removeLesson(removed);
                        }

                        // Tenta realocar a aula da outra turma
                        const relocated = tryIntraClassEjectionChain(busyLesson, 6, true);
                        if (relocated) {
                            // Tenta posicionar a aula desejada na turma alvo
                            const placed = tryIntraClassEjectionChain(lessonToPlace, 6, true);
                            if (placed) {
                                return true;
                            }
                        }

                        // Reverte 100% para o estado original caso falhe
                        currentFixed.length = 0;
                        for (const item of snapshot) {
                            currentFixed.push({ ...item });
                        }
                        rebuildBoard();
                    }
                }

                return false;
            };

            // Troca Direta entre duas turmas (Kempe Cross-Class Swap) com Transação Snapshot.
            // O número de pares cresce com turmas × horários²; o teto deixa tempo para novas tentativas.
            const tryCrossClassSwap = (lessonToPlace: FixedLesson): boolean => {
                const classId = lessonToPlace.classId;
                const originCi = classIdx.get(classId);
                if (originCi === undefined || nClasses > 12) return false;
                let checks = 0;

                for (let d1 = 0; d1 < nDays; d1++) {
                    const day1 = originalDays[d1];
                    for (let s1 = 0; s1 < slotsPerDay; s1++) {
                        const l1 = classOcc[cPos(originCi, d1, s1)];
                        if (!l1 || pinnedSlots.has(`${classId}|${day1}|${s1}`)) continue;

                        for (let d2 = 0; d2 < nDays; d2++) {
                            const day2 = originalDays[d2];
                            for (let s2 = 0; s2 < slotsPerDay; s2++) {
                                if (d1 === d2 && s1 === s2) continue;

                                for (let otherCi = 0; otherCi < nClasses; otherCi++) {
                                    if (otherCi === originCi) continue;
                                    if (++checks > 400) return false;
                                    const l2 = classOcc[cPos(otherCi, d2, s2)];
                                    const otherClassId = data.classes[otherCi].id;
                                    if (!l2 || pinnedSlots.has(`${otherClassId}|${day2}|${s2}`)) continue;

                                    if (canTeacherTakeSlotInClass(l1, day2, s2, l1, true) &&
                                        canTeacherTakeSlotInClass(l2, day1, s1, l2, true)) {
                                        
                                        const snapshot = currentFixed.map(l => ({ ...l }));

                                        const cl1 = l1;
                                        const cl2 = l2;
                                        cl1.day = day2; cl1.slotIndex = s2;
                                        cl2.day = day1; cl2.slotIndex = s1;
                                        rebuildBoard();

                                        const placed = tryIntraClassEjectionChain(lessonToPlace, 5, true);
                                        if (placed) {
                                            return true;
                                        }

                                        // Reverte 100%
                                        currentFixed.length = 0;
                                        for (const item of snapshot) {
                                            currentFixed.push({ ...item });
                                        }
                                        rebuildBoard();
                                    }
                                }
                            }
                        }
                    }
                }

                return false;
            };

            if (unplacedBlocks.length > 0) for (const failedBlock of unplacedBlocks) {
                const remainingLessons = failedBlock.size;

                for (let l = 0; l < remainingLessons; l++) {
                    const singleLesson: FixedLesson = {
                        day: '',
                        slotIndex: -1,
                        classId: failedBlock.assignment.classId,
                        teacherId: failedBlock.assignment.teacherId,
                        subjectId: failedBlock.assignment.subjectId
                    };

                    let placed = false;

                    // 1. Tenta colocar diretamente ou via cadeia de ejeção respeitando regras pedagógicas
                    placed = tryIntraClassEjectionChain(singleLesson, 8, false);

                    // 2. Se não deu, tenta cadeia de ejeção relaxando regras pedagógicas (prioridade 100% carga horária)
                    if (!placed) {
                        placed = tryIntraClassEjectionChain(singleLesson, 8, true);
                    }

                    // 3. Se não deu, tenta realocação inter-turmas atômica
                    if (!placed) {
                        placed = tryInterClassRelocation(singleLesson);
                    }

                    // 4. Se ainda não deu, tenta troca direta entre turmas atômica
                    if (!placed) {
                        placed = tryCrossClassSwap(singleLesson);
                    }

                    // Último recurso: aceita o intervalo no mesmo dia para não perder a aula.
                    if (!placed) {
                        const loose = tryPlace({
                            assignment: failedBlock.assignment,
                            size: 1,
                            consecutive: false,
                        }, 0, currentFixed, true);
                        if (loose) {
                            currentFixed = loose;
                            placed = true;
                        }
                    }

                    if (!placed) {
                        const key = `${failedBlock.assignment.teacherId}|${failedBlock.assignment.classId}|${failedBlock.assignment.subjectId}`;
                        failedAssignmentWeights[key] = (failedAssignmentWeights[key] || 0) + 20;
                        const ti = teacherIdx.get(failedBlock.assignment.teacherId);
                        const ci = classIdx.get(failedBlock.assignment.classId);
                        let teacherFree = 0;
                        let classFree = 0;
                        if (ti !== undefined) {
                            for (let di = 0; di < nDays; di++) {
                                for (let s = 0; s < slotsPerDay; s++) {
                                    const bit = 1 << s;
                                    if (!(teacherNd[tOff(ti, di)] & bit) && !(teacherMask[tOff(ti, di)] & bit)) teacherFree++;
                                }
                            }
                        }
                        if (ci !== undefined) {
                            for (let di = 0; di < nDays; di++) {
                                for (let s = 0; s < slotsPerDay; s++) {
                                    const bit = 1 << s;
                                    if (!(classNd[cOff(ci, di)] & bit) && !(classMask[cOff(ci, di)] & bit)) classFree++;
                                }
                            }
                        }
                        failures.push(diagnosePlacementFailure({
                            assignment: failedBlock.assignment,
                            teacherFreeSlots: teacherFree,
                            classFreeSlots: classFree,
                            teacherName: teacherById.get(failedBlock.assignment.teacherId)?.name,
                            className: classById.get(failedBlock.assignment.classId)?.name,
                            subjectName: subjectById.get(failedBlock.assignment.subjectId)?.name,
                            requested: 1,
                        }));
                    }
                }
            }

        // Compactação Automática com respeito estrito aos limites de aulas seguidas
        const compact = () => {
            let moved = true;
            let loopCount = 0;
            const scheduleList = data.schedule || [];

            while (moved && loopCount < 10) {
                loopCount++;
                moved = false;
                scheduleList.forEach(s => {
                    (data.classes || []).forEach(c => {
                        const cl = currentFixed.filter(f => f.day === s.day && f.classId === c.id).sort((a, b) => a.slotIndex - b.slotIndex);

                        const classBlocks: FixedLesson[][] = [];
                        let currentBlock: FixedLesson[] = [];
                        cl.forEach(f => {
                            if (currentBlock.length === 0) {
                                currentBlock.push(f);
                            } else {
                                const last = currentBlock[currentBlock.length - 1];
                                if (f.teacherId === last.teacherId && f.slotIndex === last.slotIndex + 1) {
                                    currentBlock.push(f);
                                } else {
                                    classBlocks.push(currentBlock);
                                    currentBlock = [f];
                                }
                            }
                        });
                        if (currentBlock.length > 0) classBlocks.push(currentBlock);

                        classBlocks.forEach(blk => {
                            const isProtected = blk.some(f => initialFixed.some(fl =>
                                fl.day === s.day && fl.slotIndex === f.slotIndex && fl.classId === f.classId && fl.teacherId === f.teacherId
                            ));
                            if (isProtected) return;

                            let safety = 0;
                            while (blk[0].slotIndex > 0 && safety < 20) {
                                safety++;
                                const prev = blk[0].slotIndex - 1;

                                let canMoveBlock = true;
                                const targetSlots = blk.map((_, i) => prev + i);
                                const fSample = blk[0];
                                const rule = getEffectiveGroupingRule(fSample.teacherId, fSample.classId, fSample.subjectId);

                                // Não pode fundir blocos na mesma turma criando mais aulas consecutivas do que permitido
                                const otherSubjectLessons = currentFixed.filter(o =>
                                    o.day === s.day && o.classId === fSample.classId && o.subjectId === fSample.subjectId && !blk.includes(o)
                                );
                                const combinedSubjectSlots = [...otherSubjectLessons.map(o => o.slotIndex), ...targetSlots];
                                if (getMaxConsecutiveStreak(combinedSubjectSlots) > rule.maxConsecutive) {
                                    canMoveBlock = false;
                                }
                                if (!rule.allowConsecutive && getMaxConsecutiveStreak(combinedSubjectSlots) > 1) {
                                    canMoveBlock = false;
                                }

                                const otherTeacherLessons = currentFixed.filter(o =>
                                    o.day === s.day && o.classId === fSample.classId && o.teacherId === fSample.teacherId && !blk.includes(o)
                                );
                                const combinedTeacherSlots = [...otherTeacherLessons.map(o => o.slotIndex), ...targetSlots];
                                if (getMaxConsecutiveStreak(combinedTeacherSlots) > rule.maxConsecutive) {
                                    canMoveBlock = false;
                                }

                                if (!canMoveBlock) break;

                                for (let i = 0; i < blk.length; i++) {
                                    const newSlot = prev + i;
                                    const f = blk[i];

                                    if (currentFixed.some(o => o.day === s.day && o.slotIndex === newSlot && (o.classId === f.classId || o.teacherId === f.teacherId) && !blk.includes(o))) {
                                        canMoveBlock = false; break;
                                    }
                                    const dIdx = dayIndex.get(s.day) ?? -1;
                                    const moveTi = teacherIdx.get(f.teacherId);
                                    const moveCi = classIdx.get(f.classId);
                                    const moveBit = 1 << newSlot;
                                    if (dIdx < 0 || moveTi === undefined || moveCi === undefined ||
                                        (teacherNd[tOff(moveTi, dIdx)] & moveBit) || (classNd[cOff(moveCi, dIdx)] & moveBit)) {
                                        canMoveBlock = false; break;
                                    }
                                }

                                if (!canMoveBlock) break;

                                blk.forEach(f => {
                                    f.slotIndex--;
                                });
                                moved = true;
                            }
                        });
                    });
                });
            }
        };

        compact();

        // Fechamento de Janelas de Professores respeitando limites de aulas consecutivas
        let manualMoves = false;
        (data.teachers || []).forEach(t => {
            (data.schedule || []).forEach(s => {
                const tl = currentFixed.filter(f => f.day === s.day && f.teacherId === t.id).sort((a, b) => a.slotIndex - b.slotIndex);

                const teacherBlocks: FixedLesson[][] = [];
                let currentBlock: FixedLesson[] = [];
                tl.forEach(f => {
                    if (currentBlock.length === 0) {
                        currentBlock.push(f);
                    } else {
                        const last = currentBlock[currentBlock.length - 1];
                        if (f.classId === last.classId && f.slotIndex === last.slotIndex + 1) {
                            currentBlock.push(f);
                        } else {
                            teacherBlocks.push(currentBlock);
                            currentBlock = [f];
                        }
                    }
                });
                if (currentBlock.length > 0) teacherBlocks.push(currentBlock);

                teacherBlocks.forEach((blk, idx) => {
                    if (idx === 0) return;
                    const isProtected = blk.some(f => initialFixed.some(fl =>
                        fl.day === s.day && fl.slotIndex === f.slotIndex && fl.classId === f.classId && fl.teacherId === f.teacherId
                    ));
                    if (isProtected) return;

                    const prevBlk = teacherBlocks[idx - 1];
                    const gapStart = prevBlk[prevBlk.length - 1].slotIndex + 1;

                    if (blk[0].slotIndex > gapStart) {
                        let canMoveBlock = true;
                        const target = gapStart;
                        const targetSlots = blk.map((_, i) => target + i);
                        const fSample = blk[0];
                        const rule = getEffectiveGroupingRule(fSample.teacherId, fSample.classId, fSample.subjectId);

                        // Não pode fundir blocos na mesma turma criando mais aulas consecutivas do que permitido
                        const otherSubjectLessons = currentFixed.filter(o =>
                            o.day === s.day && o.classId === fSample.classId && o.subjectId === fSample.subjectId && !blk.includes(o)
                        );
                        const combinedSubjectSlots = [...otherSubjectLessons.map(o => o.slotIndex), ...targetSlots];
                        if (getMaxConsecutiveStreak(combinedSubjectSlots) > rule.maxConsecutive) {
                            canMoveBlock = false;
                        }
                        if (!rule.allowConsecutive && getMaxConsecutiveStreak(combinedSubjectSlots) > 1) {
                            canMoveBlock = false;
                        }

                        const otherTeacherLessons = currentFixed.filter(o =>
                            o.day === s.day && o.classId === fSample.classId && o.teacherId === fSample.teacherId && !blk.includes(o)
                        );
                        const combinedTeacherSlots = [...otherTeacherLessons.map(o => o.slotIndex), ...targetSlots];
                        if (getMaxConsecutiveStreak(combinedTeacherSlots) > rule.maxConsecutive) {
                            canMoveBlock = false;
                        }

                        if (!canMoveBlock) return;

                        for (let i = 0; i < blk.length; i++) {
                            const newSlot = target + i;
                            const f = blk[i];

                            if (currentFixed.some(o => o.day === s.day && o.slotIndex === newSlot && (o.classId === f.classId || o.teacherId === f.teacherId) && !blk.includes(o))) {
                                canMoveBlock = false; break;
                            }
                            const dIdx = dayIndex.get(s.day) ?? -1;
                            const moveTi = teacherIdx.get(f.teacherId);
                            const moveCi = classIdx.get(f.classId);
                            const moveBit = 1 << newSlot;
                            if (dIdx < 0 || moveTi === undefined || moveCi === undefined ||
                                (teacherNd[tOff(moveTi, dIdx)] & moveBit) || (classNd[cOff(moveCi, dIdx)] & moveBit)) {
                                canMoveBlock = false; break;
                            }
                        }

                        if (canMoveBlock) {
                            for (let i = 0; i < blk.length; i++) {
                                blk[i].slotIndex = target + i;
                            }
                            manualMoves = true;
                        }
                    }
                });
            });
        });

        if (manualMoves) {
            compact();
        }

        // Deduplicação estrita de integridade: garante que nenhuma turma nem professor tenham 2 aulas no mesmo slot
        const uniqueFixed: FixedLesson[] = [];
        const seenClassSlots = new Set<string>();
        const seenTeacherSlots = new Set<string>();
        for (const fl of currentFixed) {
            const classKey = `${fl.classId}|${fl.day}|${fl.slotIndex}`;
            const teacherKey = `${fl.teacherId}|${fl.day}|${fl.slotIndex}`;
            if (!seenClassSlots.has(classKey) && !seenTeacherSlots.has(teacherKey)) {
                seenClassSlots.add(classKey);
                seenTeacherSlots.add(teacherKey);
                uniqueFixed.push(fl);
            }
        }
        currentFixed = uniqueFixed;
        rebuildBoard();

        // O que a compactação ou a deduplicação deixou de fora volta para a fila e é contado de verdade.
        const missing: Block[] = [];
        for (const asg of assignments) {
            if (asg.lessons <= 0) continue;
            const placed = currentFixed.filter(lesson =>
                lesson.teacherId === asg.teacherId &&
                lesson.classId === asg.classId &&
                lesson.subjectId === asg.subjectId
            ).length;
            for (let n = placed; n < asg.lessons; n++) {
                missing.push({ assignment: asg, size: 1, consecutive: false });
            }
        }
        const copyState = () => currentFixed.map(lesson => ({ ...lesson }));
        const restoreState = (snap: FixedLesson[]) => {
            currentFixed.length = 0;
            for (const lesson of snap) currentFixed.push(lesson);
            rebuildBoard();
        };
        const teacherCanUse = (teacherId: string, day: string, slot: number): boolean => {
            const di = dayIndex.get(day);
            const ti = teacherIdx.get(teacherId);
            if (di === undefined || ti === undefined || slot < 0 || slot >= slotsPerDay) return false;
            if (teacherNd[tOff(ti, di)] & (1 << slot)) return false;
            if (teacherOcc[tPos(ti, di, slot)]) return false;
            return popcount(teacherMask[tOff(ti, di)]) < teacherLimit[tOff(ti, di)];
        };
        const teacherCanUseIgnoring = (teacherId: string, day: string, slot: number, ignoring: FixedLesson[]): boolean => {
            const di = dayIndex.get(day);
            const ti = teacherIdx.get(teacherId);
            if (di === undefined || ti === undefined || slot < 0 || slot >= slotsPerDay) return false;
            if (teacherNd[tOff(ti, di)] & (1 << slot)) return false;
            const hit = teacherOcc[tPos(ti, di, slot)];
            if (hit && !ignoring.includes(hit)) return false;
            const staysOnDay = ignoring.some(item => item.teacherId === teacherId && item.day === day);
            if (staysOnDay) return true;
            let count = popcount(teacherMask[tOff(ti, di)]);
            for (const item of ignoring) {
                if (item.teacherId === teacherId && item.day === day) count--;
            }
            return count < teacherLimit[tOff(ti, di)];
        };
        // Tira a aula do horário atual dentro da própria turma. O destino pode ser o buraco
        // ou o horário de outra aula que consiga assumir esse buraco.
        const openSlotFor = (lesson: FixedLesson): boolean => {
            if (pinnedSlots.has(`${lesson.classId}|${lesson.day}|${lesson.slotIndex}`)) return false;
            const ci = classIdx.get(lesson.classId);
            if (ci === undefined || currentFixed.indexOf(lesson) < 0) return false;
            const originDay = lesson.day;
            const originSlot = lesson.slotIndex;
            const holes: { day: string; di: number; slot: number }[] = [];
            const others: FixedLesson[] = [];
            for (let di = 0; di < nDays; di++) {
                for (let slot = 0; slot < slotsPerDay; slot++) {
                    const occ = classOcc[cPos(ci, di, slot)];
                    if (!occ) {
                        if (classNd[cOff(ci, di)] & (1 << slot)) continue;
                        holes.push({ day: originalDays[di], di, slot });
                    } else if (occ !== lesson) {
                        others.push(occ);
                    }
                }
            }
            for (const hole of holes) {
                if (`${hole.day}|${hole.slot}` === `${originDay}|${originSlot}`) continue;
                if (!teacherCanUseIgnoring(lesson.teacherId, hole.day, hole.slot, [lesson])) continue;
                if (!respectsGrouping(lesson.teacherId, lesson.classId, lesson.subjectId, hole.day, hole.slot, [lesson])) continue;
                lesson.day = hole.day;
                lesson.slotIndex = hole.slot;
                rebuildBoard();
                return true;
            }
            for (const other of others) {
                if (pinnedSlots.has(`${other.classId}|${other.day}|${other.slotIndex}`)) continue;
                if (!teacherCanUseIgnoring(lesson.teacherId, other.day, other.slotIndex, [lesson, other])) continue;
                if (!teacherCanUseIgnoring(other.teacherId, originDay, originSlot, [other, lesson])) continue;
                if (!respectsGrouping(lesson.teacherId, lesson.classId, lesson.subjectId, other.day, other.slotIndex, [lesson, other])) continue;
                if (!respectsGrouping(other.teacherId, other.classId, other.subjectId, originDay, originSlot, [lesson, other])) continue;
                const otherDay = other.day;
                const otherSlot = other.slotIndex;
                other.day = originDay;
                other.slotIndex = originSlot;
                lesson.day = otherDay;
                lesson.slotIndex = otherSlot;
                rebuildBoard();
                return true;
            }
            for (const other of others) {
                if (!teacherCanUseIgnoring(lesson.teacherId, other.day, other.slotIndex, [lesson, other])) continue;
                for (const third of others) {
                    if (third === other) continue;
                    if (pinnedSlots.has(`${other.classId}|${other.day}|${other.slotIndex}`)) continue;
                    if (pinnedSlots.has(`${third.classId}|${third.day}|${third.slotIndex}`)) continue;
                    if (!teacherCanUseIgnoring(other.teacherId, third.day, third.slotIndex, [other, third, lesson])) continue;
                    if (!teacherCanUseIgnoring(third.teacherId, originDay, originSlot, [third, lesson, other])) continue;
                    if (!respectsGrouping(lesson.teacherId, lesson.classId, lesson.subjectId, other.day, other.slotIndex, [lesson, other, third])) continue;
                    if (!respectsGrouping(other.teacherId, other.classId, other.subjectId, third.day, third.slotIndex, [lesson, other, third])) continue;
                    if (!respectsGrouping(third.teacherId, third.classId, third.subjectId, originDay, originSlot, [lesson, other, third])) continue;
                    const otherDay = other.day;
                    const otherSlot = other.slotIndex;
                    const thirdDay = third.day;
                    const thirdSlot = third.slotIndex;
                    other.day = thirdDay;
                    other.slotIndex = thirdSlot;
                    third.day = originDay;
                    third.slotIndex = originSlot;
                    lesson.day = otherDay;
                    lesson.slotIndex = otherSlot;
                    rebuildBoard();
                    return true;
                }
            }
            for (const hole of holes) {
                for (const other of others) {
                    if (pinnedSlots.has(`${other.classId}|${other.day}|${other.slotIndex}`)) continue;
                    if (!teacherCanUseIgnoring(other.teacherId, hole.day, hole.slot, [other, lesson])) continue;
                    if (!teacherCanUseIgnoring(lesson.teacherId, other.day, other.slotIndex, [lesson, other])) continue;
                    if (!respectsGrouping(other.teacherId, other.classId, other.subjectId, hole.day, hole.slot, [other, lesson])) continue;
                    if (!respectsGrouping(lesson.teacherId, lesson.classId, lesson.subjectId, other.day, other.slotIndex, [other, lesson])) continue;
                    const otherDay = other.day;
                    const otherSlot = other.slotIndex;
                    other.day = hole.day;
                    other.slotIndex = hole.slot;
                    lesson.day = otherDay;
                    lesson.slotIndex = otherSlot;
                    rebuildBoard();
                    return true;
                }
            }
            return false;
        };
        const moveLessonAway = (lesson: FixedLesson): boolean => {
            if (openSlotFor(lesson)) return true;
            if (pinnedSlots.has(`${lesson.classId}|${lesson.day}|${lesson.slotIndex}`)) return false;
            const idx = currentFixed.indexOf(lesson);
            if (idx < 0) return false;
            currentFixed.splice(idx, 1);
            removeLesson(lesson);
            return tryIntraClassEjectionChain(lesson, 6, true);
        };
        // Últimas aulas: o buraco da turma está num tempo em que o professor já dá aula em outra sala,
        // ou o tempo livre dele está ocupado por alguém que também precisa sair do lugar.
        const forcePlace = (lessonToPlace: FixedLesson): boolean => {
            const ci = classIdx.get(lessonToPlace.classId);
            const ti = teacherIdx.get(lessonToPlace.teacherId);
            if (ci === undefined || ti === undefined) return false;
            const holes: { day: string; di: number; slot: number }[] = [];
            for (let di = 0; di < nDays; di++) {
                for (let slot = 0; slot < slotsPerDay; slot++) {
                    if (classOcc[cPos(ci, di, slot)]) continue;
                    if (classNd[cOff(ci, di)] & (1 << slot)) continue;
                    holes.push({ day: originalDays[di], di, slot });
                }
            }
            holes.sort((a, b) => {
                const penalty = (day: string, slot: number) => {
                    const di = dayIndex.get(day)!;
                    const mask = teacherClassMask.get(`${lessonToPlace.teacherId}|${lessonToPlace.classId}|${di}`) || 0;
                    const dist = classGapDistance(lessonToPlace.teacherId, lessonToPlace.classId, di, slot);
                    if (dist === 0 && mask) return 0;
                    if (dist === 0) return 1;
                    return 2 + dist;
                };
                return penalty(a.day, a.slot) - penalty(b.day, b.slot);
            });
            const placeAt = (day: string, slot: number) => {
                const placed: FixedLesson = { ...lessonToPlace, day, slotIndex: slot };
                currentFixed.push(placed);
                placeLesson(placed);
            };
            for (const hole of holes) {
                if (!teacherCanUse(lessonToPlace.teacherId, hole.day, hole.slot)) continue;
                if (!respectsGrouping(lessonToPlace.teacherId, lessonToPlace.classId, lessonToPlace.subjectId, hole.day, hole.slot, [])) continue;
                placeAt(hole.day, hole.slot);
                return true;
            }
            for (const hole of holes) {
                const busy = teacherOcc[tPos(ti, hole.di, hole.slot)];
                if (!busy || busy.classId === lessonToPlace.classId) continue;
                const snap = copyState();
                if (moveLessonAway(busy) && !classOcc[cPos(ci, hole.di, hole.slot)] && teacherCanUse(lessonToPlace.teacherId, hole.day, hole.slot)
                    && respectsGrouping(lessonToPlace.teacherId, lessonToPlace.classId, lessonToPlace.subjectId, hole.day, hole.slot, [])) {
                    placeAt(hole.day, hole.slot);
                    return true;
                }
                restoreState(snap);
            }
            for (let di = 0; di < nDays; di++) {
                for (let slot = 0; slot < slotsPerDay; slot++) {
                    const occ = classOcc[cPos(ci, di, slot)];
                    if (!occ || pinnedSlots.has(`${occ.classId}|${occ.day}|${occ.slotIndex}`)) continue;
                    if (!teacherCanUse(lessonToPlace.teacherId, originalDays[di], slot)) continue;
                    if (!respectsGrouping(lessonToPlace.teacherId, lessonToPlace.classId, lessonToPlace.subjectId, originalDays[di], slot, [occ])) continue;
                    const snap = copyState();
                    if (moveLessonAway(occ) && !classOcc[cPos(ci, di, slot)] && teacherCanUse(lessonToPlace.teacherId, originalDays[di], slot)
                        && respectsGrouping(lessonToPlace.teacherId, lessonToPlace.classId, lessonToPlace.subjectId, originalDays[di], slot, [])) {
                        placeAt(originalDays[di], slot);
                        return true;
                    }
                    restoreState(snap);
                    for (const hole of holes) {
                        const snapHole = copyState();
                        const occTeacher = teacherIdx.get(occ.teacherId);
                        const blocker = occTeacher === undefined ? undefined : teacherOcc[tPos(occTeacher, hole.di, hole.slot)];
                        const freed = !blocker || blocker === occ || moveLessonAway(blocker);
                        const occNow = classOcc[cPos(ci, di, slot)];
                        if (freed && occNow && moveLessonAway(occNow) && !classOcc[cPos(ci, di, slot)] && teacherCanUse(lessonToPlace.teacherId, originalDays[di], slot)
                            && respectsGrouping(lessonToPlace.teacherId, lessonToPlace.classId, lessonToPlace.subjectId, originalDays[di], slot, [])) {
                            placeAt(originalDays[di], slot);
                            return true;
                        }
                        restoreState(snapHole);
                    }
                }
            }
            return false;
        };

        const rematchClass = (classId: string): boolean => {
            const pinnedForClass = currentFixed.filter(lesson =>
                lesson.classId === classId &&
                pinnedSlots.has(`${lesson.classId}|${lesson.day}|${lesson.slotIndex}`)
            );
            const needed: { teacherId: string; subjectId: string }[] = [];
            for (const asg of assignments) {
                if (asg.classId !== classId || asg.lessons <= 0) continue;
                const alreadyPinned = pinnedForClass.filter(
                    p => p.teacherId === asg.teacherId && p.subjectId === asg.subjectId
                ).length;
                for (let n = alreadyPinned; n < asg.lessons; n++) {
                    needed.push({ teacherId: asg.teacherId, subjectId: asg.subjectId });
                }
            }
            const ci = classIdx.get(classId);
            if (ci === undefined) return false;
            if (needed.length === 0) return true;
            const spots: { day: string; di: number; slot: number }[] = [];
            for (let di = 0; di < nDays; di++) {
                for (let slot = 0; slot < slotsPerDay; slot++) {
                    if (classNd[cOff(ci, di)] & (1 << slot)) continue;
                    if (pinnedSlots.has(`${classId}|${originalDays[di]}|${slot}`)) continue;
                    spots.push({ day: originalDays[di], di, slot });
                }
            }
            if (spots.length < needed.length) return false;
            const snap = copyState();
            // Preserva aulas pinadas/manuais; rematch só reconstrói o restante.
            const removed = currentFixed.filter(lesson =>
                lesson.classId === classId &&
                !pinnedSlots.has(`${lesson.classId}|${lesson.day}|${lesson.slotIndex}`)
            );
            for (const lesson of removed) {
                const idx = currentFixed.indexOf(lesson);
                if (idx >= 0) currentFixed.splice(idx, 1);
                removeLesson(lesson);
            }
            const edges = needed.map(unit => {
                const list: number[] = [];
                for (let s = 0; s < spots.length; s++) {
                    if (teacherCanUse(unit.teacherId, spots[s].day, spots[s].slot)) list.push(s);
                }
                return list;
            });
            const withinDailyLimit = (unitIndex: number, spotIndex: number, matchSlot: number[]): boolean => {
                const unit = needed[unitIndex];
                const spot = spots[spotIndex];
                const ti = teacherIdx.get(unit.teacherId);
                if (ti === undefined) return false;
                let count = popcount(teacherMask[tOff(ti, spot.di)]) + 1;
                for (let s = 0; s < spots.length; s++) {
                    const matched = matchSlot[s];
                    if (matched < 0 || spots[s].di !== spot.di) continue;
                    if (needed[matched].teacherId === unit.teacherId) count++;
                }
                if (count > teacherLimit[tOff(ti, spot.di)]) return false;
                const subjectSlots = [spot.slot];
                const teacherSlots = [spot.slot];
                for (let s = 0; s < spots.length; s++) {
                    const matched = matchSlot[s];
                    if (matched < 0 || spots[s].di !== spot.di) continue;
                    if (needed[matched].teacherId === unit.teacherId) teacherSlots.push(spots[s].slot);
                    if (needed[matched].subjectId === unit.subjectId) subjectSlots.push(spots[s].slot);
                }
                const rule = getEffectiveGroupingRule(unit.teacherId, classId, unit.subjectId);
                const tc = tcLimits.get(`${unit.teacherId}|${classId}|${unit.subjectId}`);
                if (subjectSlots.length > rule.maxDaily || getMaxConsecutiveStreak(subjectSlots) > rule.maxConsecutive) return false;
                if (tc && (teacherSlots.length > tc.maxDaily || getMaxConsecutiveStreak(teacherSlots) > tc.maxStreak)) return false;
                return true;
            };
            const solve = (): number[] | null => {
                const matchSlot = new Array<number>(spots.length).fill(-1);
                const seen = new Array<boolean>(spots.length);
                const unitMatched = new Array<boolean>(needed.length).fill(false);
                const dfs = (unitIndex: number): boolean => {
                    for (const spotIndex of edges[unitIndex]) {
                        if (seen[spotIndex] || !withinDailyLimit(unitIndex, spotIndex, matchSlot)) continue;
                        seen[spotIndex] = true;
                        const previous = matchSlot[spotIndex];
                        if (previous < 0 || dfs(previous)) {
                            matchSlot[spotIndex] = unitIndex;
                            unitMatched[unitIndex] = true;
                            return true;
                        }
                    }
                    return false;
                };
                for (let unitIndex = 0; unitIndex < needed.length; unitIndex++) {
                    if (unitMatched[unitIndex]) continue;
                    seen.fill(false);
                    dfs(unitIndex);
                }
                const placed = matchSlot.filter(unitIndex => unitIndex >= 0).length;
                return placed === needed.length ? matchSlot : null;
            };
            let matchSlot = solve();
            if (!matchSlot) {
                for (let attempt = 0; attempt < 6 && !matchSlot; attempt++) {
                    for (let i = needed.length - 1; i > 0; i--) {
                        const j = Math.floor(Math.random() * (i + 1));
                        const swapUnit = needed[i];
                        needed[i] = needed[j];
                        needed[j] = swapUnit;
                        const swapEdges = edges[i];
                        edges[i] = edges[j];
                        edges[j] = swapEdges;
                    }
                    matchSlot = solve();
                }
            }
            if (!matchSlot) {
                restoreState(snap);
                return false;
            }
            const used = new Set<number>();
            for (let s = 0; s < spots.length; s++) {
                const unitIndex = matchSlot[s];
                if (unitIndex < 0 || used.has(unitIndex)) continue;
                used.add(unitIndex);
                const unit = needed[unitIndex];
                const spot = spots[s];
                const placed: FixedLesson = {
                    day: spot.day,
                    slotIndex: spot.slot,
                    classId,
                    teacherId: unit.teacherId,
                    subjectId: unit.subjectId
                };
                currentFixed.push(placed);
                placeLesson(placed);
            }
            return true;
        };

        // Troca dirigida: o buraco da turma está num tempo em que o professor dá aula
        // em outra sala, ou o tempo livre dele está ocupado por alguém que também
        // está preso. Um swap na turma do bloqueio libera o encaixe sem varrer a escola inteira.
        const tryConflictSwap = (lessonToPlace: FixedLesson, relaxGrouping: boolean): boolean => {
            const classId = lessonToPlace.classId;
            const teacherId = lessonToPlace.teacherId;
            const ci = classIdx.get(classId);
            const ti = teacherIdx.get(teacherId);
            if (ci === undefined || ti === undefined) return false;

            const holes: { di: number; slot: number }[] = [];
            for (let di = 0; di < nDays; di++) {
                for (let slot = 0; slot < slotsPerDay; slot++) {
                    if (classNd[cOff(ci, di)] & (1 << slot)) continue;
                    if (classOcc[cPos(ci, di, slot)]) continue;
                    holes.push({ di, slot });
                }
            }
            if (holes.length === 0) return false;

            const shuffle = <T,>(items: T[]): T[] => {
                for (let i = items.length - 1; i > 0; i--) {
                    const j = Math.floor(Math.random() * (i + 1));
                    const swap = items[i];
                    items[i] = items[j];
                    items[j] = swap;
                }
                return items;
            };
            shuffle(holes);

            const groupingOk = (lesson: FixedLesson, day: string, slot: number, ignore: FixedLesson[]) => {
                if (relaxGrouping) return true;
                return respectsGrouping(lesson.teacherId, lesson.classId, lesson.subjectId, day, slot, ignore);
            };

            const freeing = new Set<string>();
            const freeTeacherAt = (
                busyTeacherId: string,
                day: string,
                slot: number,
                protect: FixedLesson[],
                depth: number
            ): boolean => {
                const di = dayIndex.get(day);
                const bti = teacherIdx.get(busyTeacherId);
                if (di === undefined || bti === undefined || slot < 0 || slot >= slotsPerDay) return false;
                if (teacherNd[tOff(bti, di)] & (1 << slot)) return false;
                if (!teacherOcc[tPos(bti, di, slot)]) return true;

                const key = `${busyTeacherId}|${day}|${slot}`;
                if (freeing.has(key)) return false;
                freeing.add(key);
                const snap = copyState();
                let freed = false;
                try {
                    const busy = teacherOcc[tPos(bti, di, slot)];
                    if (!busy || protect.includes(busy) || pinnedSlots.has(`${busy.classId}|${busy.day}|${busy.slotIndex}`)) {
                        return false;
                    }
                    const bci = classIdx.get(busy.classId);
                    if (bci === undefined) return false;

                    const destinations: { d2: number; s2: number }[] = [];
                    for (let d2 = 0; d2 < nDays; d2++) {
                        for (let s2 = 0; s2 < slotsPerDay; s2++) {
                            if (d2 === di && s2 === slot) continue;
                            destinations.push({ d2, s2 });
                        }
                    }
                    shuffle(destinations);

                    for (const dest of destinations) {
                        if (classOcc[cPos(bci, dest.d2, dest.s2)]) continue;
                        if (classNd[cOff(bci, dest.d2)] & (1 << dest.s2)) continue;
                        const destDay = originalDays[dest.d2];
                        if (!teacherCanUseIgnoring(busyTeacherId, destDay, dest.s2, [busy])) continue;
                        if (!groupingOk(busy, destDay, dest.s2, [busy])) continue;
                        busy.day = destDay;
                        busy.slotIndex = dest.s2;
                        rebuildBoard();
                        freed = true;
                        return true;
                    }

                    for (const dest of destinations) {
                        const other = classOcc[cPos(bci, dest.d2, dest.s2)];
                        if (!other || other === busy || other.teacherId === busy.teacherId) continue;
                        if (protect.includes(other) || pinnedSlots.has(`${other.classId}|${other.day}|${other.slotIndex}`)) continue;
                        const canBusyTakeOther = () => teacherCanUseIgnoring(busy.teacherId, other.day, other.slotIndex, [busy, other]);
                        const canOtherTakeBusy = () => teacherCanUseIgnoring(other.teacherId, busy.day, busy.slotIndex, [busy, other]);
                        if (!canBusyTakeOther()) continue;
                        if (!canOtherTakeBusy() && depth > 0) {
                            const otherDi = dayIndex.get(busy.day);
                            const otherTi = teacherIdx.get(other.teacherId);
                            const blocked = otherDi !== undefined && otherTi !== undefined
                                ? teacherOcc[tPos(otherTi, otherDi, busy.slotIndex)]
                                : undefined;
                            const otherNd = otherDi !== undefined && otherTi !== undefined
                                ? (teacherNd[tOff(otherTi, otherDi)] & (1 << busy.slotIndex)) !== 0
                                : true;
                            if (blocked && !otherNd) {
                                freeTeacherAt(other.teacherId, busy.day, busy.slotIndex, protect.concat(busy, other), depth - 1);
                            }
                        }
                        if (!canBusyTakeOther() || !canOtherTakeBusy()) continue;
                        if (!groupingOk(busy, other.day, other.slotIndex, [busy, other])) continue;
                        if (!groupingOk(other, busy.day, busy.slotIndex, [busy, other])) continue;
                        const otherDay = other.day;
                        const otherSlot = other.slotIndex;
                        other.day = busy.day;
                        other.slotIndex = busy.slotIndex;
                        busy.day = otherDay;
                        busy.slotIndex = otherSlot;
                        rebuildBoard();
                        freed = true;
                        return true;
                    }
                    return false;
                } finally {
                    freeing.delete(key);
                    if (!freed) restoreState(snap);
                }
            };

            const placeAt = (day: string, slot: number) => {
                const placed: FixedLesson = { ...lessonToPlace, day, slotIndex: slot };
                currentFixed.push(placed);
                placeLesson(placed);
            };

            for (const hole of holes) {
                const day = originalDays[hole.di];
                if (teacherNd[tOff(ti, hole.di)] & (1 << hole.slot)) continue;
                if (!teacherCanUse(teacherId, day, hole.slot)) continue;
                if (!groupingOk(lessonToPlace, day, hole.slot, [])) continue;
                placeAt(day, hole.slot);
                return true;
            }

            for (const hole of holes) {
                const day = originalDays[hole.di];
                if (teacherNd[tOff(ti, hole.di)] & (1 << hole.slot)) continue;
                const snap = copyState();
                if (freeTeacherAt(teacherId, day, hole.slot, [], 1)
                    && !classOcc[cPos(ci, hole.di, hole.slot)]
                    && teacherCanUse(teacherId, day, hole.slot)
                    && groupingOk(lessonToPlace, day, hole.slot, [])) {
                    placeAt(day, hole.slot);
                    return true;
                }
                restoreState(snap);
            }

            const classSlots: { di: number; slot: number }[] = [];
            for (let di = 0; di < nDays; di++) {
                for (let slot = 0; slot < slotsPerDay; slot++) classSlots.push({ di, slot });
            }
            shuffle(classSlots);

            for (const spot of classSlots) {
                const occ = classOcc[cPos(ci, spot.di, spot.slot)];
                if (!occ || pinnedSlots.has(`${occ.classId}|${occ.day}|${occ.slotIndex}`)) continue;
                if (teacherNd[tOff(ti, spot.di)] & (1 << spot.slot)) continue;
                const day = originalDays[spot.di];
                for (const hole of holes) {
                    const holeDay = originalDays[hole.di];
                    const snap = copyState();
                    let teacherReady = teacherCanUseIgnoring(teacherId, day, spot.slot, [occ]);
                    if (!teacherReady) teacherReady = freeTeacherAt(teacherId, day, spot.slot, [occ], 1);
                    if (!teacherReady || !teacherCanUseIgnoring(teacherId, day, spot.slot, [occ])) {
                        restoreState(snap);
                        continue;
                    }
                    let occupantReady = teacherCanUseIgnoring(occ.teacherId, holeDay, hole.slot, [occ]);
                    if (!occupantReady) occupantReady = freeTeacherAt(occ.teacherId, holeDay, hole.slot, [occ], 1);
                    if (!occupantReady || !teacherCanUseIgnoring(occ.teacherId, holeDay, hole.slot, [occ])) {
                        restoreState(snap);
                        continue;
                    }
                    if (classOcc[cPos(ci, hole.di, hole.slot)]) {
                        restoreState(snap);
                        continue;
                    }
                    const originDay = occ.day;
                    const originSlot = occ.slotIndex;
                    occ.day = holeDay;
                    occ.slotIndex = hole.slot;
                    rebuildBoard();
                    const slotFree = !classOcc[cPos(ci, spot.di, spot.slot)];
                    const teacherFree = teacherCanUse(teacherId, day, spot.slot);
                    const groupingFits = groupingOk(lessonToPlace, day, spot.slot, [])
                        && groupingOk(occ, holeDay, hole.slot, [occ]);
                    if (slotFree && teacherFree && groupingFits) {
                        placeAt(day, spot.slot);
                        return true;
                    }
                    occ.day = originDay;
                    occ.slotIndex = originSlot;
                    restoreState(snap);
                }
            }

            // O ocupante do único horário livre não pode ir ao buraco (ND).
            // Um terceiro professor da turma assume o buraco e abre o lugar dele.
            if (holes.length > 0 && holes.length <= 3) {
                const teacherIsNd = (id: string, di: number, slot: number) => {
                    const idx = teacherIdx.get(id);
                    return idx === undefined || (teacherNd[tOff(idx, di)] & (1 << slot)) !== 0;
                };
                type Cycle = {
                    spotDi: number;
                    spotSlot: number;
                    destDi: number;
                    destSlot: number;
                    holeDi: number;
                    holeSlot: number;
                    occ: FixedLesson;
                    other: FixedLesson;
                    cost: number;
                };
                const cycles: Cycle[] = [];
                for (const spot of classSlots) {
                    const occ = classOcc[cPos(ci, spot.di, spot.slot)];
                    if (!occ || pinnedSlots.has(`${occ.classId}|${occ.day}|${occ.slotIndex}`)) continue;
                    if (teacherIsNd(teacherId, spot.di, spot.slot)) continue;
                    for (let destDi = 0; destDi < nDays; destDi++) {
                        for (let destSlot = 0; destSlot < slotsPerDay; destSlot++) {
                            if (destDi === spot.di && destSlot === spot.slot) continue;
                            const other = classOcc[cPos(ci, destDi, destSlot)];
                            if (!other || other === occ || other.teacherId === occ.teacherId) continue;
                            if (pinnedSlots.has(`${other.classId}|${other.day}|${other.slotIndex}`)) continue;
                            if (teacherIsNd(occ.teacherId, destDi, destSlot)) continue;
                            for (const hole of holes) {
                                if (teacherIsNd(other.teacherId, hole.di, hole.slot)) continue;
                                const spotDay = originalDays[spot.di];
                                const destDay = originalDays[destDi];
                                const holeDay = originalDays[hole.di];
                                const placingOk = teacherCanUseIgnoring(teacherId, spotDay, spot.slot, [occ]);
                                const occOk = teacherCanUseIgnoring(occ.teacherId, destDay, destSlot, [occ, other]);
                                const otherOk = teacherCanUseIgnoring(other.teacherId, holeDay, hole.slot, [other]);
                                cycles.push({
                                    spotDi: spot.di,
                                    spotSlot: spot.slot,
                                    destDi,
                                    destSlot,
                                    holeDi: hole.di,
                                    holeSlot: hole.slot,
                                    occ,
                                    other,
                                    cost: (placingOk ? 0 : 1) + (occOk ? 0 : 1) + (otherOk ? 0 : 1),
                                });
                            }
                        }
                    }
                }
                cycles.sort((a, b) => a.cost - b.cost);
                let freedTries = 0;
                for (const cycle of cycles) {
                    const spotDay = originalDays[cycle.spotDi];
                    const destDay = originalDays[cycle.destDi];
                    const holeDay = originalDays[cycle.holeDi];
                    if (cycle.cost === 0 && !(
                        groupingOk(lessonToPlace, spotDay, cycle.spotSlot, [])
                        && groupingOk(cycle.occ, destDay, cycle.destSlot, [cycle.occ, cycle.other])
                        && groupingOk(cycle.other, holeDay, cycle.holeSlot, [cycle.occ, cycle.other])
                    )) continue;
                    if (cycle.cost > 0) {
                        if (freedTries >= 16) break;
                        freedTries++;
                    }
                    const snap = copyState();
                    let ready = teacherCanUseIgnoring(teacherId, spotDay, cycle.spotSlot, [cycle.occ]);
                    if (!ready) ready = freeTeacherAt(teacherId, spotDay, cycle.spotSlot, [cycle.occ, cycle.other], 1)
                        && teacherCanUseIgnoring(teacherId, spotDay, cycle.spotSlot, [cycle.occ]);
                    if (ready) {
                        ready = teacherCanUseIgnoring(cycle.occ.teacherId, destDay, cycle.destSlot, [cycle.occ, cycle.other]);
                        if (!ready) ready = freeTeacherAt(cycle.occ.teacherId, destDay, cycle.destSlot, [cycle.occ, cycle.other], 1)
                            && teacherCanUseIgnoring(cycle.occ.teacherId, destDay, cycle.destSlot, [cycle.occ, cycle.other]);
                    }
                    if (ready) {
                        ready = teacherCanUseIgnoring(cycle.other.teacherId, holeDay, cycle.holeSlot, [cycle.other]);
                        if (!ready) ready = freeTeacherAt(cycle.other.teacherId, holeDay, cycle.holeSlot, [cycle.occ, cycle.other], 1)
                            && teacherCanUseIgnoring(cycle.other.teacherId, holeDay, cycle.holeSlot, [cycle.other]);
                    }
                    const occNow = classOcc[cPos(ci, cycle.spotDi, cycle.spotSlot)];
                    const otherNow = classOcc[cPos(ci, cycle.destDi, cycle.destSlot)];
                    const holeBusy = classOcc[cPos(ci, cycle.holeDi, cycle.holeSlot)];
                    const groupingFits = groupingOk(lessonToPlace, spotDay, cycle.spotSlot, [])
                        && groupingOk(cycle.occ, destDay, cycle.destSlot, [cycle.occ, cycle.other])
                        && groupingOk(cycle.other, holeDay, cycle.holeSlot, [cycle.occ, cycle.other]);
                    if (ready && occNow === cycle.occ && otherNow === cycle.other && !holeBusy && groupingFits) {
                        cycle.other.day = holeDay;
                        cycle.other.slotIndex = cycle.holeSlot;
                        cycle.occ.day = destDay;
                        cycle.occ.slotIndex = cycle.destSlot;
                        rebuildBoard();
                        if (!classOcc[cPos(ci, cycle.spotDi, cycle.spotSlot)] && teacherCanUse(teacherId, spotDay, cycle.spotSlot)) {
                            placeAt(spotDay, cycle.spotSlot);
                            return true;
                        }
                    }
                    restoreState(snap);
                }
            }
            return false;
        };

        if (missing.length > 0) {
            const classesToRepair = [...new Set(missing.map(item => item.assignment.classId))];
            for (const classId of classesToRepair) rematchClass(classId);
            missing.length = 0;
            for (const asg of assignments) {
                if (asg.lessons <= 0) continue;
                const placed = currentFixed.filter(lesson =>
                    lesson.teacherId === asg.teacherId &&
                    lesson.classId === asg.classId &&
                    lesson.subjectId === asg.subjectId
                ).length;
                for (let n = placed; n < asg.lessons; n++) missing.push({ assignment: asg, size: 1, consecutive: false });
            }
        }

        if (missing.length > 0) {
            failures.length = 0;
            for (const failedBlock of missing) {
                const singleLesson: FixedLesson = {
                    day: '',
                    slotIndex: -1,
                    classId: failedBlock.assignment.classId,
                    teacherId: failedBlock.assignment.teacherId,
                    subjectId: failedBlock.assignment.subjectId
                };
                let placed = tryIntraClassEjectionChain(singleLesson, 8, true)
                    || tryInterClassRelocation(singleLesson)
                    || forcePlace(singleLesson)
                    || (missing.length <= 16 && (
                        tryConflictSwap(singleLesson, false)
                        || tryConflictSwap(singleLesson, true)
                    ));
                if (!placed) {
                    const loose = tryPlace({
                        assignment: failedBlock.assignment,
                        size: 1,
                        consecutive: false,
                    }, 0, currentFixed, true);
                    if (loose) {
                        currentFixed = loose;
                        placed = true;
                    }
                }
                if (!placed) {
                    const key = `${failedBlock.assignment.teacherId}|${failedBlock.assignment.classId}|${failedBlock.assignment.subjectId}`;
                    failedAssignmentWeights[key] = (failedAssignmentWeights[key] || 0) + 20;
                    const ti = teacherIdx.get(failedBlock.assignment.teacherId);
                    const ci = classIdx.get(failedBlock.assignment.classId);
                    let teacherFree = 0;
                    let classFree = 0;
                    if (ti !== undefined) {
                        for (let di = 0; di < nDays; di++) {
                            for (let s = 0; s < slotsPerDay; s++) {
                                const bit = 1 << s;
                                if (!(teacherNd[tOff(ti, di)] & bit) && !(teacherMask[tOff(ti, di)] & bit)) teacherFree++;
                            }
                        }
                    }
                    if (ci !== undefined) {
                        for (let di = 0; di < nDays; di++) {
                            for (let s = 0; s < slotsPerDay; s++) {
                                const bit = 1 << s;
                                if (!(classNd[cOff(ci, di)] & bit) && !(classMask[cOff(ci, di)] & bit)) classFree++;
                            }
                        }
                    }
                    failures.push(diagnosePlacementFailure({
                        assignment: failedBlock.assignment,
                        teacherFreeSlots: teacherFree,
                        classFreeSlots: classFree,
                        teacherName: teacherById.get(failedBlock.assignment.teacherId)?.name,
                        className: classById.get(failedBlock.assignment.classId)?.name,
                        subjectName: subjectById.get(failedBlock.assignment.subjectId)?.name,
                        requested: 1,
                    }));
                }
            }
        } else {
            failures.length = 0;
        }
        }

        if (seed) failures.length = 0;

        // Junta as aulas do mesmo professor na mesma turma no mesmo dia.
        // Não pode dar a primeira no 2º tempo e voltar só no 6º se existir um horário mais perto.
        if (seed && softOpts.minimizeMovement !== false) {
            const spreadByPair = () => {
                const costs = new Map<string, number>();
                const groups = new Map<string, FixedLesson[]>();
                for (const lesson of currentFixed) {
                    if (lesson.slotIndex < 0) continue;
                    const key = `${lesson.teacherId}|${lesson.classId}|${lesson.day}`;
                    const list = groups.get(key);
                    if (list) list.push(lesson);
                    else groups.set(key, [lesson]);
                }
                for (const [key, lessons] of groups) {
                    if (lessons.length < 2) continue;
                    lessons.sort((a, b) => a.slotIndex - b.slotIndex);
                    let cost = 0;
                    for (let index = 1; index < lessons.length; index++) {
                        const gap = lessons[index].slotIndex - lessons[index - 1].slotIndex - 1;
                        if (gap >= 2) cost += gap * gap * 5;
                        else if (gap === 1) cost += 1;
                    }
                    if (cost > 0) costs.set(key, cost);
                }
                return costs;
            };
            const spreadImproves = (before: Map<string, number>, after: Map<string, number>) => {
                let better = false;
                const keys = new Set([...before.keys(), ...after.keys()]);
                for (const key of keys) {
                    const next = after.get(key) || 0;
                    const prev = before.get(key) || 0;
                    if (next > prev) return false;
                    if (next < prev) better = true;
                }
                return better;
            };
            const isPinned = (lesson: FixedLesson) => pinnedSlots.has(`${lesson.classId}|${lesson.day}|${lesson.slotIndex}`);
            const classAt = (classId: string, day: string, slot: number) => {
                const di = dayIndex.get(day);
                const ci = classIdx.get(classId);
                if (di === undefined || ci === undefined) return undefined;
                return classOcc[cPos(ci, di, slot)];
            };
            const teacherAt = (teacherId: string, day: string, slot: number) => {
                const di = dayIndex.get(day);
                const ti = teacherIdx.get(teacherId);
                if (di === undefined || ti === undefined) return undefined;
                return teacherOcc[tPos(ti, di, slot)];
            };
            const allowedAt = (teacherId: string, classId: string, day: string, slot: number) => {
                const di = dayIndex.get(day);
                const ci = classIdx.get(classId);
                const ti = teacherIdx.get(teacherId);
                if (di === undefined || ci === undefined || ti === undefined) return false;
                const bit = 1 << slot;
                return !(classNd[cOff(ci, di)] & bit) && !(teacherNd[tOff(ti, di)] & bit);
            };
            const allowed = (lesson: FixedLesson, slot: number) => allowedAt(lesson.teacherId, lesson.classId, lesson.day, slot);
            const lessonsOnDay = (teacherId: string, day: string) => {
                let count = 0;
                for (const lesson of currentFixed) {
                    if (lesson.teacherId === teacherId && lesson.day === day && lesson.slotIndex >= 0) count++;
                }
                return count;
            };
            const withinDailyLimit = (teacherId: string, day: string, extra: number) => {
                const di = dayIndex.get(day);
                const ti = teacherIdx.get(teacherId);
                if (di === undefined || ti === undefined) return false;
                return lessonsOnDay(teacherId, day) + extra <= teacherLimit[tOff(ti, di)];
            };
            const commitRelocation = (moves: { lesson: FixedLesson; day: string; slot: number }[]) => {
                if (moves.length === 0 || moves.some(move => isPinned(move.lesson))) return false;
                const before = spreadByPair();
                const snapshot = moves.map(move => ({ day: move.lesson.day, slot: move.lesson.slotIndex }));
                for (const move of moves) removeLesson(move.lesson);
                for (const move of moves) {
                    move.lesson.day = move.day;
                    move.lesson.slotIndex = move.slot;
                }
                for (const move of moves) placeLesson(move.lesson);
                const sane = moves.every(move => {
                    const di = dayIndex.get(move.lesson.day);
                    const ci = classIdx.get(move.lesson.classId);
                    const ti = teacherIdx.get(move.lesson.teacherId);
                    if (di === undefined || ci === undefined || ti === undefined) return false;
                    return classOcc[cPos(ci, di, move.lesson.slotIndex)] === move.lesson
                        && teacherOcc[tPos(ti, di, move.lesson.slotIndex)] === move.lesson;
                });
                const grouped = sane && moves.every(move => respectsGrouping(
                    move.lesson.teacherId,
                    move.lesson.classId,
                    move.lesson.subjectId,
                    move.lesson.day,
                    move.lesson.slotIndex,
                    [move.lesson],
                    true
                ));
                if (sane && grouped && spreadImproves(before, spreadByPair())) return true;
                for (const move of moves) removeLesson(move.lesson);
                moves.forEach((move, index) => {
                    move.lesson.day = snapshot[index].day;
                    move.lesson.slotIndex = snapshot[index].slot;
                });
                for (const move of moves) placeLesson(move.lesson);
                return false;
            };
            const commitMoves = (moves: { lesson: FixedLesson; slot: number }[]) => (
                commitRelocation(moves.map(move => ({ lesson: move.lesson, day: move.lesson.day, slot: move.slot })))
            );
            const planInto = (
                lesson: FixedLesson,
                slot: number,
                locked: Map<FixedLesson, number>
            ): Map<FixedLesson, number> | null => {
                const already = locked.get(lesson);
                if (already !== undefined) return already === slot ? locked : null;
                if (locked.size >= 8 || isPinned(lesson) || !allowed(lesson, slot)) return null;
                const next = new Map(locked);
                next.set(lesson, slot);
                for (const [other, otherSlot] of next) {
                    if (other !== lesson && otherSlot === slot && (other.classId === lesson.classId || other.teacherId === lesson.teacherId)) {
                        return null;
                    }
                }
                const conflicts: FixedLesson[] = [];
                const classMate = classAt(lesson.classId, lesson.day, slot);
                const teacherMate = teacherAt(lesson.teacherId, lesson.day, slot);
                if (classMate && classMate !== lesson && !next.has(classMate)) conflicts.push(classMate);
                if (teacherMate && teacherMate !== lesson && teacherMate !== classMate && !next.has(teacherMate)) conflicts.push(teacherMate);
                let plan = next;
                for (const conflict of conflicts) {
                    const placed = planInto(conflict, lesson.slotIndex, plan);
                    if (!placed) return null;
                    plan = placed;
                }
                return plan;
            };
            const tryPull = (mover: FixedLesson, anchor: FixedLesson) => {
                if (isPinned(mover)) return false;
                const oldDistance = Math.abs(mover.slotIndex - anchor.slotIndex);
                const candidates: number[] = [];
                for (let slot = 0; slot < slotsPerDay; slot++) {
                    if (slot !== mover.slotIndex && Math.abs(slot - anchor.slotIndex) < oldDistance) candidates.push(slot);
                }
                candidates.sort((a, b) => Math.abs(a - anchor.slotIndex) - Math.abs(b - anchor.slotIndex));
                for (const slot of candidates) {
                    const plan = planInto(mover, slot, new Map());
                    if (!plan) continue;
                    const moves = [...plan.entries()]
                        .filter(([lesson, nextSlot]) => lesson.slotIndex !== nextSlot)
                        .map(([lesson, nextSlot]) => ({ lesson, slot: nextSlot }));
                    if (commitMoves(moves)) return true;
                }
                return false;
            };
            // O mesmo dia não tem vaga sem abrir outro intervalo. Leva uma das aulas
            // para outro dia, trocando com quem consegue assumir o tempo que ficou livre.
            const trySendAway = (lesson: FixedLesson) => {
                if (isPinned(lesson)) return false;
                const originDay = lesson.day;
                const originSlot = lesson.slotIndex;
                for (const day of originalDays) {
                    if (day === originDay) continue;
                    const siblings = currentFixed.filter(item =>
                        item !== lesson
                        && item.teacherId === lesson.teacherId
                        && item.classId === lesson.classId
                        && item.day === day
                        && item.slotIndex >= 0
                    );
                    const slots: number[] = [];
                    for (let slot = 0; slot < slotsPerDay; slot++) {
                        if (siblings.length > 0 && !siblings.some(item => Math.abs(item.slotIndex - slot) === 1)) continue;
                        if (!allowedAt(lesson.teacherId, lesson.classId, day, slot)) continue;
                        if (teacherAt(lesson.teacherId, day, slot)) continue;
                        slots.push(slot);
                    }
                    slots.sort((a, b) => {
                        const emptyA = classAt(lesson.classId, day, a) ? 1 : 0;
                        const emptyB = classAt(lesson.classId, day, b) ? 1 : 0;
                        return emptyA - emptyB;
                    });
                    for (const slot of slots) {
                        const classMate = classAt(lesson.classId, day, slot);
                        const moves: { lesson: FixedLesson; day: string; slot: number }[] = [
                            { lesson, day, slot },
                        ];
                        if (classMate) {
                            if (isPinned(classMate) || classMate.teacherId === lesson.teacherId) continue;
                            const keepsADouble = currentFixed.some(item =>
                                item !== classMate
                                && item.teacherId === classMate.teacherId
                                && item.classId === classMate.classId
                                && item.day === classMate.day
                                && item.slotIndex >= 0
                                && Math.abs(item.slotIndex - classMate.slotIndex) === 1
                            );
                            if (keepsADouble) continue;
                            if (!allowedAt(classMate.teacherId, classMate.classId, originDay, originSlot)) continue;
                            const blocker = teacherAt(classMate.teacherId, originDay, originSlot);
                            if (blocker && blocker !== lesson) continue;
                            if (!withinDailyLimit(classMate.teacherId, originDay, 1)) continue;
                            moves.push({ lesson: classMate, day: originDay, slot: originSlot });
                        }
                        if (!withinDailyLimit(lesson.teacherId, day, 1)) continue;
                        if (commitRelocation(moves)) return true;
                    }
                }
                return false;
            };
            for (let pass = 0; pass < 20; pass++) {
                const groups = new Map<string, FixedLesson[]>();
                for (const lesson of currentFixed) {
                    if (lesson.slotIndex < 0) continue;
                    const key = `${lesson.teacherId}|${lesson.classId}|${lesson.day}`;
                    const list = groups.get(key);
                    if (list) list.push(lesson);
                    else groups.set(key, [lesson]);
                }
                let improved = false;
                for (const lessons of groups.values()) {
                    if (lessons.length < 2) continue;
                    lessons.sort((a, b) => a.slotIndex - b.slotIndex);
                    for (let index = 1; index < lessons.length; index++) {
                        const earlier = lessons[index - 1];
                        const later = lessons[index];
                        if (later.slotIndex - earlier.slotIndex <= 1) continue;
                        const gap = later.slotIndex - earlier.slotIndex - 1;
                        if (
                            tryPull(later, earlier)
                            || tryPull(earlier, later)
                            || (gap >= 2 && (trySendAway(later) || trySendAway(earlier)))
                        ) {
                            improved = true;
                            break;
                        }
                    }
                    if (improved) break;
                }
                if (!improved) break;
            }
        }

        const allFailures = structuralFailures.concat(failures);
        return { fixedLessons: currentFixed, failures: allFailures, score: calculateScore(currentFixed, allFailures) };
    };

    let bestResult = { fixedLessons: [] as FixedLesson[], failures: [] as SchedulingFailure[], score: -Infinity };
    let stagnant = 0;
    const maxIters = 400; // Explora até 400 iterações com GRASP e cadeias de ejeção
    const startTime = Date.now();
    const completeBudgetMs = 15000;
    // Com aulas ainda de fora, continua a busca além da grade já completa.
    const conflictBudgetMs = 28000;

    let reportedProgress = 5;
    let lastProgressAt = 0;

    if (onProgress) {
        onProgress(reportedProgress, "Iniciando motor de balanceamento pedagógico...");
    }

    // O percentual acompanha o tempo da busca, não o teto de 400 tentativas.
    // A grade costuma fechar em poucos segundos, então a barra não pode ficar em 5% e saltar para 100%.
    const reportSearchProgress = (force = false) => {
        if (!onProgress) return;
        const now = Date.now();
        if (!force && now - lastProgressAt < 200) return;
        const elapsed = now - startTime;
        const placed = bestResult.score === -Infinity ? 0 : bestResult.fixedLessons.length;
        const complete = bestResult.score !== -Infinity && bestResult.failures.length === 0;
        // Sobe de forma contínua durante a busca e chega perto do fim
        // no mesmo instante em que a grade costuma ficar pronta.
        const next = elapsed < 8500
            ? 8 + (elapsed / 8500) * 88
            : 96;
        const progress = Math.min(96, Math.max(reportedProgress, Math.round(next)));
        if (!force && progress === reportedProgress) return;
        lastProgressAt = now;
        reportedProgress = progress;
        const message = progress < 30
            ? "Verificando disponibilidade dos professores..."
            : progress < 68
                ? `Distribuindo aulas e professores... (${placed} aulas alocadas)`
                : complete
                    ? "Otimizando a grade e a continuidade das aulas..."
                    : `Ajustando os horários restantes... (${placed} aulas alocadas)`;
        onProgress(progress, message);
    };

    for (let iter = 1; iter <= maxIters; iter++) {
        throwIfGeneratorAborted(signal);

        // Cede ao event loop para o AbortSignal poder disparar na main thread
        if (yieldEvery > 0 && iter % yieldEvery === 0) {
            await new Promise<void>(resolve => setTimeout(resolve, 0));
            throwIfGeneratorAborted(signal);
        }

        // Grade incompleta ganha mais tempo. O limite fica abaixo do timeout de 45s do worker.
        const unresolved = bestResult.score === -Infinity || bestResult.failures.length > 0;
        const budget = unresolved ? conflictBudgetMs : completeBudgetMs;
        if (iter > 8 && (Date.now() - startTime) > budget) {
            break;
        }

        const attempt = runAttempt();

        if (bestResult.score === -Infinity || attempt.failures.length < bestResult.failures.length ||
            (attempt.failures.length === bestResult.failures.length && attempt.score > bestResult.score)) {
            bestResult = attempt;
            stagnant = 0;
        } else {
            stagnant++;
        }

        reportSearchProgress();

        // A heurística já concentra professores e fecha janelas; para quando novas tentativas não melhoram a nota.
        if (bestResult.failures.length === 0 && stagnant >= 12) {
            break;
        }

        // Parada antecipada: 100% da carga horária e um teto de refinamento
        if (bestResult.failures.length === 0 && (iter >= 40 || (Date.now() - startTime) > 8000)) {
            break;
        }
    }

    if (bestResult.fixedLessons.length > 0) {
        onProgress?.(97, 'Conferindo os retornos à mesma turma em toda a escola...');
        throwIfGeneratorAborted(signal);
        const keptFailures = bestResult.failures;
        const polished = runAttempt(bestResult.fixedLessons);
        // A missing lesson is an additional weekly quota, not an occupied or pinned cell.
        // Only clear a placement failure after recounting the actual subject load.
        const subjectKey = (l: { classId: string; subjectId: string }) => `${l.classId}|${l.subjectId}`;
        const remaining = new Map<string, number>();
        for (const c of data.classes) for (const [s, n] of Object.entries(c.lessonsPerSubject || {})) remaining.set(`${c.id}|${s}`, n);
        for (const l of polished.fixedLessons) remaining.set(subjectKey(l), (remaining.get(subjectKey(l)) ?? 0) - 1);
        const missing = keptFailures.filter(f => {
            const k = subjectKey(f), left = remaining.get(k) ?? 0;
            if (f.reason === 'NO_TEACHER' || !teacherById.has(f.teacherId) || left <= 0) return false;
            remaining.set(k, left - 1);
            return true;
        });
        const fixedLessons = await repair(polished.fixedLessons, 5000, missing);
        const recovered = new Set(missing.filter(f => fixedLessons.length > polished.fixedLessons.length &&
            fixedLessons.filter(l => l.classId === f.classId && l.subjectId === f.subjectId).length === classById.get(f.classId)?.lessonsPerSubject[f.subjectId]));
        bestResult = { ...polished, fixedLessons, failures: keptFailures.filter(f => !recovered.has(f)) };
    }
    if (incumbent) {
        const oldIssues = dailyGroupingIssues(incumbent, getEffectiveGroupingRule).size;
        const newIssues = dailyGroupingIssues(bestResult.fixedLessons, getEffectiveGroupingRule).size;
        if (bestResult.failures.length || oldIssues < newIssues ||
            (oldIssues === newIssues && classReturns(incumbent).length < classReturns(bestResult.fixedLessons).length)) {
            bestResult = { fixedLessons: incumbent, failures: [], score: calculateScore(incumbent, []) };
        }
    }

    throwIfGeneratorAborted(signal);

    if (onProgress) {
        const returns = softOpts.minimizeMovement !== false ? classReturns(bestResult.fixedLessons).length : 0;
        onProgress(100, bestResult.failures.length ? 'Grade gerada com aulas pendentes.'
            : returns ? `Carga completa; ${returns} retorno(s) à mesma turma no dia.`
                : 'Grade gerada com sucesso!');
    }

    return { fixedLessons: bestResult.fixedLessons, failures: bestResult.failures };
}

// Handler do Web Worker
if (typeof self !== 'undefined' && typeof window === 'undefined') {
    self.onmessage = async (e: MessageEvent) => {
        try {
            const { setupData, previousLessons } = e.data;
            const result = await runGeneratorEngine(setupData, (progress, message) => {
                self.postMessage({ type: 'PROGRESS', progress, message });
            }, { previousLessons });
            self.postMessage({ type: 'SUCCESS', result });
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : 'Erro durante a geração do horário';
            self.postMessage({ type: 'ERROR', error: message });
        }
    };
}
