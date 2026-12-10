import React, { useState, useMemo, useEffect } from 'react';
import { SetupData, FixedLesson } from '../../types';
import { DAYS_OF_WEEK } from '../../constants';
import { excelService } from '../../services/excelService';
import { ensureScheduleSlots, scheduleService } from '../../services/scheduleService';
import { safeInstitutionLogo } from '../../utils/safeMedia';
import './timetable-result.css';

interface TimetableResultViewProps {
    data: SetupData;
    setData?: React.Dispatch<React.SetStateAction<SetupData>>;
    onReprocess?: () => void;
    onLicenseNeeded?: () => void;
    activeLicenseStatus?: string;
    isAdmin?: boolean;
    isStandalonePage?: boolean;
}

type ViewMode = 'TEACHER' | 'CLASS' | 'WEEKLY';

export const TimetableResultView: React.FC<TimetableResultViewProps> = ({
    data,
    setData,
    onReprocess,
    activeLicenseStatus,
    isAdmin,
    onLicenseNeeded,
    isStandalonePage = false,
}) => {
    const normalizedData = useMemo(() => ensureScheduleSlots(data), [data]);
    const logoSrc = safeInstitutionLogo(normalizedData.institution?.logo);
    const [rejectedLogo, setRejectedLogo] = useState<string | null>(null);
    const schoolLogo = logoSrc && rejectedLogo !== logoSrc ? logoSrc : null;
    const isLocked = !normalizedData.isLicensed && !isAdmin;
    const [viewMode, setViewMode] = useState<ViewMode>('WEEKLY');
    const [showFailureDetails, setShowFailureDetails] = useState(false);
    const [isEditMode, setIsEditMode] = useState(false);
    const [selectedSlot, setSelectedSlot] = useState<{ day: string; slotIndex: number; classId: string; teacherId: string } | null>(null);
    const [editFeedback, setEditFeedback] = useState<string | null>(null);

    const activeDays = useMemo(() => {
        return normalizedData.weekConfig?.activeDays && normalizedData.weekConfig.activeDays.length > 0
            ? normalizedData.weekConfig.activeDays
            : DAYS_OF_WEEK;
    }, [normalizedData.weekConfig]);

    const colorStyle = (color?: string) => ({
        '--tt-subject': /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(color || '') ? color : '#597398',
    } as React.CSSProperties);

    // Carrega a solução protegida sob demanda se a grade estiver licenciada e a solução ainda não estiver em memória
    useEffect(() => {
        const currentId = data.id;
        if (isLocked || !currentId || (data.fixedLessons && data.fixedLessons.length > 0) || !setData) return;
        let active = true;
        scheduleService.getScheduleSolution(currentId)
            .then(solution => {
                if (!active || !solution || solution.length === 0) return;
                setData(prev => (prev.id === currentId ? { ...prev, fixedLessons: solution } : prev));
            })
            .catch(err => console.warn("Aviso ao carregar solução da grade:", err.message));
        return () => { active = false; };
    }, [isLocked, data.id]);

    const handlePrint = () => {
        if (isLocked) return;
        window.print();
    };

    // Mantém @page landscape sem nome apenas enquanto o relatório de grade está montado
    // (evita quebra de página em branco causada por named page e não vaza para outras telas).
    useEffect(() => {
        if (typeof document === 'undefined') return;
        const styleEl = document.createElement('style');
        styleEl.setAttribute('data-horium-print-page', 'landscape');
        styleEl.textContent = '@media print { @page { size: landscape; margin: 8mm; } }';
        document.head.appendChild(styleEl);
        return () => {
            styleEl.remove();
        };
    }, []);

    const sortedClasses = useMemo(() => {
        return [...normalizedData.classes].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    }, [normalizedData.classes]);

    const [selectedId, setSelectedId] = useState<string>('general-week');
    const [selectedDayIndex, setSelectedDayIndex] = useState<number>(0);

    const lessons = useMemo(() => {
        if (!normalizedData.schedule || normalizedData.schedule.length === 0) return [];
        return normalizedData.schedule[0]?.slots.filter(s => s.type === 'AULA') || [];
    }, [normalizedData.schedule]);

    const entitiesList = useMemo(() => {
        if (viewMode === 'CLASS') return sortedClasses;
        if (viewMode === 'TEACHER') return normalizedData.teachers;
        if (viewMode === 'WEEKLY') return sortedClasses;
        return [];
    }, [viewMode, sortedClasses, normalizedData.teachers]);

    const currentEntityName = useMemo(() => {
        if (viewMode === 'WEEKLY') return activeDays[selectedDayIndex] || DAYS_OF_WEEK[selectedDayIndex];
        return entitiesList.find(e => e.id === selectedId)?.name || 'Selecione um item';
    }, [entitiesList, selectedId, viewMode, selectedDayIndex, activeDays]);

    const handleNavigate = (direction: 'prev' | 'next') => {
        if (viewMode === 'WEEKLY') {
            const totalDays = activeDays.length;
            const nextDay = direction === 'next' ? (selectedDayIndex + 1) % totalDays : (selectedDayIndex - 1 + totalDays) % totalDays;
            setSelectedDayIndex(nextDay);
            return;
        }

        const list = entitiesList;
        if (list.length <= 1) return;
        const currentIndex = list.findIndex(item => item.id === selectedId);
        if (currentIndex === -1) return;
        const nextIndex = direction === 'next' ? (currentIndex + 1) % list.length : (currentIndex - 1 + list.length) % list.length;
        setSelectedSlot(null);
        setSelectedId(list[nextIndex].id);
    };

    const handleModeChange = (mode: ViewMode) => {
        setViewMode(mode);
        setIsEditMode(false);
        setSelectedSlot(null);
        setEditFeedback(null);
        if (mode === 'WEEKLY') {
            setSelectedId('general-week');
            setSelectedDayIndex(0);
        } else if (mode === 'CLASS') {
            setSelectedId(sortedClasses[0]?.id || '');
        } else if (mode === 'TEACHER') {
            setSelectedId(normalizedData.teachers[0]?.id || '');
        } else {
            setSelectedId('');
        }
    };

    const currentEntityLessonCount = useMemo(() => {
        if (viewMode === 'WEEKLY' || !selectedId) return { allocated: 0, total: 0 };

        const allocated = normalizedData.fixedLessons?.filter(fl =>
            viewMode === 'CLASS' ? fl.classId === selectedId : fl.teacherId === selectedId
        ).length || 0;

        let total = 0;
        if (viewMode === 'CLASS') {
            const classroom = normalizedData.classes.find(c => c.id === selectedId);
            if (classroom) {
                total = (Object.values(classroom.lessonsPerSubject || {}) as number[]).reduce((acc: number, val: number) => acc + (val || 0), 0);
            }
        } else { // TEACHER
            const teacher = normalizedData.teachers.find(t => t.id === selectedId);
            if (teacher && teacher.classAssignments) {
                Object.entries(teacher.classAssignments).forEach(([subjectId, assignments]) => {
                    Object.entries(assignments).forEach(([classId, status]) => {
                        if (status === 'OBRIGATORIAMENTE') {
                            const classroom = normalizedData.classes.find(c => c.id === classId);
                            if (classroom) {
                                total += classroom.lessonsPerSubject[subjectId] || 0;
                            }
                        }
                    });
                });
            }
            const teacherFailures = (normalizedData.failures || []).filter(f => f.teacherId === selectedId).length;
            total = Math.max(total, allocated + teacherFailures);
        }

        return { allocated, total };
    }, [normalizedData.fixedLessons, normalizedData.failures, selectedId, viewMode, normalizedData.classes, normalizedData.teachers]);

    const checkMovePossibility = (
        teacherId: string,
        classId: string,
        day: string,
        slotIndex: number,
        currentFixed: FixedLesson[],
        ignoreLesson?: { day: string; slotIndex: number; classId: string; teacherId: string }
    ) => {
        const isIgnored = (fl: FixedLesson) =>
            ignoreLesson &&
            fl.day === ignoreLesson.day &&
            fl.slotIndex === ignoreLesson.slotIndex &&
            fl.classId === ignoreLesson.classId &&
            fl.teacherId === ignoreLesson.teacherId;

        const teacherConflict = currentFixed.some(fl => !isIgnored(fl) && fl.day === day && fl.slotIndex === slotIndex && fl.teacherId === teacherId);
        const classConflict = currentFixed.some(fl => !isIgnored(fl) && fl.day === day && fl.slotIndex === slotIndex && fl.classId === classId);

        const dIdx = activeDays.indexOf(day);
        const teacher = normalizedData.teachers.find(t => t.id === teacherId);
        const teacherAvail = teacher?.availability?.[`${dIdx}-${slotIndex}`] !== 'ND';
        const classAvail = normalizedData.classes.find(c => c.id === classId)?.timeConstraints?.[`${dIdx}-${slotIndex}`] !== 'ND';

        const dailyLimit = teacher?.dailyLimits?.[dIdx];
        const teacherDayCount = currentFixed.filter(fl => !isIgnored(fl) && fl.teacherId === teacherId && fl.day === day).length;
        const withinDailyLimit = dailyLimit === undefined || teacherDayCount + 1 <= dailyLimit;

        return {
            possible: !teacherConflict && !classConflict && teacherAvail && classAvail && withinDailyLimit,
            teacherConflict,
            classConflict,
            teacherAvail,
            classAvail,
            withinDailyLimit
        };
    };

    const describeMoveFailure = (check: ReturnType<typeof checkMovePossibility>, teacherName?: string) => {
        if (!check.teacherAvail) return `${teacherName || 'O professor'} está indisponível (ND) neste horário.`;
        if (!check.classAvail) return 'A turma possui bloqueio (ND) neste horário.';
        if (check.teacherConflict) return `${teacherName || 'O professor'} já possui aula em outra turma neste horário.`;
        if (!check.withinDailyLimit) return `${teacherName || 'O professor'} atingiu o limite diário de aulas neste dia.`;
        if (check.classConflict) return 'A turma já possui uma aula neste horário.';
        return 'Movimento não permitido neste horário.';
    };

    const handleCellClick = (dayIndex: number, slotIndex: number) => {
        if (!isEditMode || !setData) return;

        const day = activeDays[dayIndex];
        const currentFixed = normalizedData.fixedLessons || [];
        const existingLesson = currentFixed.find(fl => fl.day === day && fl.slotIndex === slotIndex &&
            (viewMode === 'CLASS' ? fl.classId === selectedId : fl.teacherId === selectedId));

        if (!selectedSlot) {
            if (existingLesson) {
                setSelectedSlot({ day, slotIndex, classId: existingLesson.classId, teacherId: existingLesson.teacherId });
                setEditFeedback(null);
            }
            return;
        }

        // Se clicar no mesmo, desseleciona
        if (selectedSlot.day === day && selectedSlot.slotIndex === slotIndex) {
            setSelectedSlot(null);
            setEditFeedback(null);
            return;
        }

        // Troca entre duas aulas na mesma turma quando ambas as posições são válidas
        if (existingLesson && viewMode === 'CLASS' && existingLesson.classId === selectedSlot.classId) {
            const withoutBoth = currentFixed.filter(fl =>
                !(fl.day === selectedSlot.day && fl.slotIndex === selectedSlot.slotIndex && fl.classId === selectedSlot.classId && fl.teacherId === selectedSlot.teacherId) &&
                !(fl.day === existingLesson.day && fl.slotIndex === existingLesson.slotIndex && fl.classId === existingLesson.classId && fl.teacherId === existingLesson.teacherId)
            );
            const firstMove = checkMovePossibility(selectedSlot.teacherId, selectedSlot.classId, day, slotIndex, withoutBoth);
            const secondMove = checkMovePossibility(existingLesson.teacherId, existingLesson.classId, selectedSlot.day, selectedSlot.slotIndex, withoutBoth);

            if (firstMove.possible && secondMove.possible) {
                const newFixed = currentFixed.map(fl => {
                    if (fl.day === selectedSlot.day && fl.slotIndex === selectedSlot.slotIndex &&
                        fl.classId === selectedSlot.classId && fl.teacherId === selectedSlot.teacherId) {
                        return { ...fl, day, slotIndex, isManual: true };
                    }
                    if (fl.day === existingLesson.day && fl.slotIndex === existingLesson.slotIndex &&
                        fl.classId === existingLesson.classId && fl.teacherId === existingLesson.teacherId) {
                        return { ...fl, day: selectedSlot.day, slotIndex: selectedSlot.slotIndex, isManual: true };
                    }
                    return fl;
                });
                const manualLessons = newFixed.filter(fl => fl.isManual);
                setData(prev => ({
                    ...prev,
                    fixedLessons: newFixed,
                    pinnedLessons: manualLessons
                }));
                setSelectedSlot(null);
                setEditFeedback('Aulas trocadas e fixadas manualmente.');
                return;
            }

            const t1 = normalizedData.teachers.find(t => t.id === selectedSlot.teacherId)?.name;
            const t2 = normalizedData.teachers.find(t => t.id === existingLesson.teacherId)?.name;
            setEditFeedback(!firstMove.possible ? describeMoveFailure(firstMove, t1) : describeMoveFailure(secondMove, t2));
            return;
        }

        // Tenta mover para slot livre
        const moveCheck = checkMovePossibility(selectedSlot.teacherId, selectedSlot.classId, day, slotIndex, currentFixed, selectedSlot);

        if (moveCheck.possible) {
            const newFixed = currentFixed.map(fl => {
                if (fl.day === selectedSlot.day && fl.slotIndex === selectedSlot.slotIndex &&
                    fl.classId === selectedSlot.classId && fl.teacherId === selectedSlot.teacherId) {
                    return { ...fl, day, slotIndex, isManual: true };
                }
                return fl;
            });
            const manualLessons = newFixed.filter(fl => fl.isManual);
            setData(prev => ({
                ...prev,
                fixedLessons: newFixed,
                pinnedLessons: manualLessons
            }));
            setSelectedSlot(null);
            setEditFeedback(null);
        } else {
            const teacherName = normalizedData.teachers.find(t => t.id === selectedSlot.teacherId)?.name;
            setEditFeedback(describeMoveFailure(moveCheck, teacherName));
            if (existingLesson) {
                setSelectedSlot({ day, slotIndex, classId: existingLesson.classId, teacherId: existingLesson.teacherId });
            }
        }
    };

    return (
        <div className={`tt-workspace ${isStandalonePage ? 'tt-standalone' : ''}`}>
            <div className="tt-intro no-print">
                <div><p>Planejamento escolar</p><h1>Grade de horários</h1></div>
                <div className="tt-school">{schoolLogo ? (
                    <img src={schoolLogo} alt="" onError={() => setRejectedLogo(schoolLogo)} />
                ) : (
                    <span className="material-symbols-outlined" aria-hidden="true">school</span>
                )}
                    <div><strong>{normalizedData.institution?.name || 'Instituição de ensino'}</strong>
                    <small>{[normalizedData.institution?.shift, normalizedData.institution?.year].filter(Boolean).join(' · ')}</small></div>
                </div>
            </div>

            {/* FAILURES BANNER */}
            {normalizedData.failures && normalizedData.failures.length > 0 && (
                <div className="bg-amber-50 dark:bg-amber-950/30 border-b border-amber-200 dark:border-amber-900/60 px-4 sm:px-6 py-3 no-print shrink-0">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                        <span className="material-symbols-outlined text-amber-500 text-lg">warning</span>
                        <p className="text-xs text-amber-800 dark:text-amber-300 font-medium">
                            Atenção: <strong>{normalizedData.failures.length}</strong> aula(s) não puderam ser alocadas.
                        </p>
                        <button
                            type="button"
                            onClick={() => setShowFailureDetails(open => !open)}
                            className="text-[11px] font-bold text-amber-800 dark:text-amber-200 underline"
                        >
                            {showFailureDetails ? 'Ocultar motivos' : 'Ver motivos'}
                        </button>
                    </div>
                    {onReprocess && (
                        <button
                            onClick={onReprocess}
                            className="px-3 py-1 bg-amber-500 hover:bg-amber-600 text-white rounded text-[11px] font-bold transition-all shadow-sm flex items-center gap-1"
                        >
                            <span className="material-symbols-outlined text-sm">refresh</span>
                            Tentar Otimizar Novamente
                        </button>
                    )}
                    </div>
                    {showFailureDetails && (
                        <ul className="mt-2 ml-8 space-y-1 max-h-36 overflow-y-auto">
                            {normalizedData.failures.map((failure, index) => {
                                const className = normalizedData.classes.find(item => item.id === failure.classId)?.name || 'Turma';
                                const teacherName = normalizedData.teachers.find(item => item.id === failure.teacherId)?.name || 'Professor';
                                const subjectName = normalizedData.subjects.find(item => item.id === failure.subjectId)?.name || 'Disciplina';
                                const reasonLabel = failure.reason === 'TEACHER_LIMIT'
                                    ? 'limite de aulas do professor'
                                    : failure.reason === 'CLASS_LIMIT'
                                        ? 'limite de aulas da turma'
                                        : failure.reason === 'CONFLICT'
                                            ? 'choque de horário'
                                            : failure.reason === 'NO_TEACHER'
                                                ? 'sem professor elegível'
                                                : 'sem horário disponível';
                                return (
                                    <li key={`${failure.classId}-${failure.subjectId}-${index}`} className="text-[11px] text-amber-900 dark:text-amber-100">
                                        <strong>{className}</strong> · {subjectName} · {teacherName}: {reasonLabel}
                                        {failure.details ? `. ${failure.details}` : ''}
                                        {failure.suggestions?.length ? (
                                            <span className="block text-amber-700 dark:text-amber-200/90 mt-0.5">
                                                Sugestão: {failure.suggestions[0]}
                                            </span>
                                        ) : null}
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                </div>
            )}

            <div className="tt-layout">
                {/* SIDEBAR NAVIGATION */}
                <aside aria-label="Controles da visualização da grade" className="tt-navigation no-print">
                    <div className="px-4 py-3 border-b border-gray-100 dark:border-gray-800 flex justify-between items-center">
                        <span className="text-xs font-semibold text-gray-500 dark:text-gray-400">Visualização</span>
                        {setData && !isLocked && entitiesList.length > 0 && (
                            <button
                                onClick={() => {
                                    if (viewMode === 'WEEKLY') handleModeChange('CLASS');
                                    setIsEditMode(!isEditMode);
                                    setSelectedSlot(null);
                                    setEditFeedback(null);
                                }}
                                aria-pressed={isEditMode}
                                title={viewMode === 'WEEKLY' ? 'Editar horários por turma' : 'Alternar edição de horários'}
                                className={`text-[10px] font-bold px-3 py-2 rounded-lg transition-colors flex items-center gap-1.5 ${isEditMode ? 'bg-amber-500 text-white shadow-sm' : 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300 hover:bg-gray-200'}`}
                            >
                                <span className="material-symbols-outlined text-xs">{isEditMode ? 'edit_off' : 'edit'}</span>
                                {isEditMode ? 'MODO EDIÇÃO' : 'EDITAR'}
                            </button>
                        )}
                    </div>

                    <div className="px-3 py-2 grid grid-cols-3 gap-1.5 bg-gray-50 dark:bg-gray-900/50 mx-3 my-2 rounded-xl border border-gray-100 dark:border-gray-800">
                        {[
                            { id: 'CLASS' as ViewMode, icon: 'groups', label: 'Turma' },
                            { id: 'TEACHER' as ViewMode, icon: 'person', label: 'Professor' },
                            { id: 'WEEKLY' as ViewMode, icon: 'calendar_view_week', label: 'Geral' }
                        ].map(opt => (
                            <button
                                key={opt.id}
                                onClick={() => handleModeChange(opt.id)}
                                aria-pressed={viewMode === opt.id}
                                className={`flex flex-col items-center gap-1 py-2 px-1 rounded-lg text-xs font-semibold transition-all ${viewMode === opt.id ? 'bg-primary text-white shadow-sm' : 'text-gray-500 hover:bg-white dark:hover:bg-gray-800'}`}
                            >
                                <span className="material-symbols-outlined text-[18px]">{opt.icon}</span>
                                <span className="text-[9px] uppercase tracking-tighter">{opt.label}</span>
                            </button>
                        ))}
                    </div>

                    <div className="flex-1 min-h-0 overflow-x-auto md:overflow-y-auto px-3 pb-2 md:pb-3 flex gap-1 md:block md:space-y-1 custom-scrollbar">
                        {viewMode === 'WEEKLY' ? (
                            activeDays.map((day, idx) => (
                                <button
                                    key={day}
                                    onClick={() => setSelectedDayIndex(idx)}
                                    className={`min-w-[128px] md:min-w-0 md:w-full text-left px-3 py-2 rounded-lg text-xs font-semibold transition-colors flex items-center justify-between border ${selectedDayIndex === idx ? 'bg-primary/10 text-primary border-primary/20 shadow-sm' : 'border-transparent text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-800'}`}
                                >
                                    <span>{day}</span>
                                    <span className="material-symbols-outlined text-xs">arrow_forward_ios</span>
                                </button>
                            ))
                        ) : (
                            entitiesList.map(entity => (
                                <button
                                    key={entity.id}
                                    onClick={() => { setSelectedId(entity.id); setSelectedSlot(null); }}
                                    className={`min-w-[150px] md:min-w-0 md:w-full text-left px-3 py-2 rounded-lg text-xs font-semibold transition-all flex items-center justify-between ${selectedId === entity.id ? 'bg-primary text-white shadow-sm' : 'text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-800'}`}
                                >
                                    <span className="truncate pr-2">{entity.name}</span>
                                    <span className="text-[10px] opacity-70">
                                        {viewMode === 'CLASS' ? 'Turma' : (entity as any).department || 'Geral'}
                                    </span>
                                </button>
                            ))
                        )}
                    </div>
                </aside>

                {/* MAIN PRINT / VIEW AREA */}
                <section aria-label="Quadro de horários" className="tt-main">
                    {/* TOP ACTION BAR */}
                    <div className="flex justify-between items-center mb-4 no-print flex-wrap gap-3">
                        <div className="flex flex-wrap items-center gap-2">
                            <button
                                aria-label="Item anterior"
                                onClick={() => handleNavigate('prev')}
                                className="size-9 rounded-xl bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 flex items-center justify-center text-gray-600 dark:text-gray-300 hover:border-primary shadow-sm focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-primary/15"
                            >
                                <span className="material-symbols-outlined text-sm">chevron_left</span>
                            </button>
                            <h2 className="text-sm sm:text-base font-bold text-gray-800 dark:text-white tracking-tight">
                                {currentEntityName}
                            </h2>
                            <button
                                aria-label="Próximo item"
                                onClick={() => handleNavigate('next')}
                                className="size-9 rounded-xl bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 flex items-center justify-center text-gray-600 dark:text-gray-300 hover:border-primary shadow-sm focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-primary/15"
                            >
                                <span className="material-symbols-outlined text-sm">chevron_right</span>
                            </button>

                            {viewMode !== 'WEEKLY' && (
                                <span className="text-xs text-gray-500 font-medium ml-2">
                                    ({currentEntityLessonCount.allocated} de {currentEntityLessonCount.total || currentEntityLessonCount.allocated} aulas)
                                </span>
                            )}
                        </div>

                        <div className="tt-actions flex flex-wrap items-center gap-2">
                            {onReprocess && (
                                <button
                                    onClick={() => {
                                        if (isLocked) {
                                            onLicenseNeeded?.();
                                            return;
                                        }
                                        onReprocess();
                                    }}
                                    title="Reprocessar e gerar uma nova grade de horários com os critérios configurados"
                                className="px-3.5 py-2.5 bg-primary hover:bg-primary/90 active:scale-95 text-white rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-all shadow-sm shadow-primary/20"
                                >
                                    <span className="material-symbols-outlined text-sm">refresh</span>
                                    Reprocessar
                                </button>
                            )}
                            <button
                                onClick={handlePrint}
                                disabled={isLocked}
                                className={`px-3 py-2.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-all shadow-sm ${isLocked ? 'bg-gray-200 text-gray-400 cursor-not-allowed' : 'bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 hover:bg-gray-50'}`}
                            >
                                <span className="material-symbols-outlined text-sm">print</span>
                                Imprimir
                            </button>
                            <button
                                onClick={() => {
                                    if (isLocked) {
                                        onLicenseNeeded?.();
                                        return;
                                    }
                                    if (viewMode === 'WEEKLY') {
                                        excelService.exportWeeklyView(normalizedData);
                                    } else {
                                        excelService.exportEntityView(viewMode, selectedId, normalizedData);
                                    }
                                }}
                                className="tt-export px-3 py-2.5 rounded-xl text-xs font-semibold flex items-center gap-1.5"
                            >
                                <span className="material-symbols-outlined text-sm">download</span>
                                Exportar Excel
                            </button>
                        </div>
                    </div>

                    {/* LOCK OVERLAY IF NOT LICENSED */}
                    {isEditMode && editFeedback && !isLocked && (
                        <div role="status" className="mb-3 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs font-semibold text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-200 no-print">
                            {editFeedback}
                        </div>
                    )}
                    <div className="relative flex-1">
                        {isLocked ? (
                            <div className="bg-white dark:bg-gray-900 border-2 border-dashed border-primary/30 rounded-3xl p-10 md:p-16 text-center flex flex-col items-center justify-center min-h-[420px] shadow-sm animate-in fade-in duration-300">
                                <div className="size-20 bg-primary/10 text-primary rounded-3xl flex items-center justify-center mb-6 shadow-inner">
                                    <span className="material-symbols-outlined text-4xl">lock</span>
                                </div>
                                <h3 className="text-2xl font-black text-gray-900 dark:text-white mb-3 tracking-tight">Grade Otimizada com Sucesso!</h3>
                                <p className="text-sm text-gray-600 dark:text-gray-300 max-w-md mb-8 leading-relaxed">
                                    Para visualizar a grade completa de todas as turmas, imprimir e exportar para Excel, ative a licença para as turmas da sua instituição.
                                </p>
                                <button
                                    onClick={onLicenseNeeded}
                                    className="px-8 py-4 bg-primary hover:bg-primary/90 text-white font-black text-sm uppercase tracking-widest rounded-2xl shadow-xl shadow-primary/30 transition-all active:scale-95 flex items-center gap-3"
                                >
                                    <span className="material-symbols-outlined">workspace_premium</span>
                                    Adquirir Licença
                                </button>
                            </div>
                        ) : (
                            /* TIMETABLE GRID */
                            <div className="tt-sheet print-area">
                                {/* PRINT HEADER */}
                                <div className="hidden print:flex print-header">
                                    {schoolLogo && <img className="tt-print-logo" src={schoolLogo} alt="" />}
                                    <h1 className="font-black uppercase tracking-tight text-black">{normalizedData.institution?.name || 'Horário Escolar'}</h1>
                                    <p className="tt-print-day">{currentEntityName}</p>
                                    {normalizedData.institution?.shift && <p className="tt-print-shift">{normalizedData.institution.shift}</p>}
                                </div>

                            <div className="tt-scroll custom-scrollbar" tabIndex={0} role="region" aria-label="Tabela de horários">
                            {viewMode === 'WEEKLY' ? (
                                <table className="w-full border-collapse border border-gray-300 dark:border-gray-700 text-xs timetable-table min-w-[700px]" style={{ '--tt-columns': sortedClasses.length } as React.CSSProperties}>
                                    <thead>
                                        <tr className="bg-primary text-white">
                                            <th className="border border-gray-300 dark:border-gray-700 p-2 text-center uppercase tracking-wider font-bold w-24">Hora</th>
                                            {sortedClasses.map(c => (
                                                <th key={c.id} className="border border-gray-300 dark:border-gray-700 p-2 text-center uppercase tracking-wider font-bold">
                                                    {c.name}
                                                </th>
                                            ))}
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {lessons.map((lesson, slotIdx) => (
                                            <tr key={lesson.id} className="text-center h-12">
                                                <td className="border border-gray-300 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/80 font-bold text-[10px] time-cell">
                                                    <div>{lesson.start} - {lesson.end}</div>
                                                    <span className="text-gray-400 text-[9px]">{slotIdx + 1}ª Aula</span>
                                                </td>
                                                {sortedClasses.map(c => {
                                                    const activeDay = activeDays[selectedDayIndex] || DAYS_OF_WEEK[selectedDayIndex];
                                                    const lessonItem = normalizedData.fixedLessons?.find(fl => fl.day === activeDay && fl.slotIndex === slotIdx && fl.classId === c.id);
                                                    const subject = normalizedData.subjects.find(s => s.id === lessonItem?.subjectId);
                                                    const teacher = normalizedData.teachers.find(t => t.id === lessonItem?.teacherId);

                                                    return (
                                                        <td
                                                            key={c.id}
                                                            className="border border-gray-300 dark:border-gray-700 p-1 font-bold transition-all relative"
                                                            style={colorStyle(subject?.color)}
                                                        >
                                                            {lessonItem ? (
                                                                <div className="tt-lesson">
                                                                    <div className="flex items-center gap-0.5">
                                                                        <span className="font-black text-xs text-slate-900">{subject?.shortName || subject?.name}</span>
                                                                        {lessonItem.isManual && (
                                                                            <span className="material-symbols-outlined text-[11px] text-amber-600 dark:text-amber-400" title="Aula fixada manualmente">push_pin</span>
                                                                        )}
                                                                    </div>
                                                                    <span className="text-[10px] text-slate-700 font-medium">{teacher?.name}</span>
                                                                </div>
                                                            ) : (
                                                                <span className="text-gray-300 dark:text-gray-600">-</span>
                                                            )}
                                                        </td>
                                                    );
                                                })}
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            ) : (
                                <table className="w-full border-collapse border border-gray-300 dark:border-gray-700 text-xs timetable-table min-w-[600px]" style={{ '--tt-columns': activeDays.length } as React.CSSProperties}>
                                    <thead>
                                        <tr className="bg-primary text-white">
                                            <th className="border border-gray-300 dark:border-gray-700 p-2 text-center uppercase tracking-wider font-bold w-24">Hora</th>
                                            {activeDays.map(day => (
                                                <th key={day} className="border border-gray-300 dark:border-gray-700 p-2 text-center uppercase tracking-wider font-bold">
                                                    {day}
                                                </th>
                                            ))}
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {lessons.map((lesson, slotIdx) => (
                                            <tr key={lesson.id} className="text-center h-12">
                                                <td className="border border-gray-300 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/80 font-bold text-[10px] time-cell">
                                                    <div>{lesson.start} - {lesson.end}</div>
                                                    <span className="text-gray-400 text-[9px]">{slotIdx + 1}ª Aula</span>
                                                </td>
                                                {activeDays.map((day, dayIdx) => {
                                                    const lessonItem = normalizedData.fixedLessons?.find(fl => fl.day === day && fl.slotIndex === slotIdx &&
                                                        (viewMode === 'CLASS' ? fl.classId === selectedId : fl.teacherId === selectedId));
                                                    const subject = normalizedData.subjects.find(s => s.id === lessonItem?.subjectId);
                                                    const otherEntity = viewMode === 'CLASS'
                                                        ? normalizedData.teachers.find(t => t.id === lessonItem?.teacherId)?.name
                                                        : normalizedData.classes.find(c => c.id === lessonItem?.classId)?.name;

                                                    const isSelected = selectedSlot?.day === day && selectedSlot?.slotIndex === slotIdx;

                                                    return (
                                                        <td
                                                            key={day}
                                                            onClick={() => handleCellClick(dayIdx, slotIdx)}
                                                            tabIndex={isEditMode ? 0 : undefined}
                                                            onKeyDown={e => { if (isEditMode && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); handleCellClick(dayIdx, slotIdx); } }}
                                                            className={`border border-gray-300 dark:border-gray-700 p-1 font-bold transition-all relative ${isEditMode ? 'cursor-pointer hover:ring-2 hover:ring-primary/50' : ''} ${isSelected ? 'ring-4 ring-amber-500 bg-amber-100 dark:bg-amber-900/40 z-10 scale-[1.02]' : ''}`}
                                                            style={colorStyle(subject?.color)}
                                                        >
                                                            {lessonItem ? (
                                                                <div className="tt-lesson">
                                                                    <div className="flex items-center gap-0.5">
                                                                        <span className="font-black text-xs text-slate-900">{subject?.shortName || subject?.name}</span>
                                                                        {lessonItem.isManual && (
                                                                            <span className="material-symbols-outlined text-[11px] text-amber-600 dark:text-amber-400" title="Aula fixada manualmente">push_pin</span>
                                                                        )}
                                                                    </div>
                                                                    {otherEntity && <span className="text-[10px] text-slate-700 font-medium">({otherEntity})</span>}
                                                                </div>
                                                            ) : (
                                                                <span className="text-gray-300 dark:text-gray-600">-</span>
                                                            )}
                                                        </td>
                                                    );
                                                })}
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            )}</div>
                            {normalizedData.subjects.length > 0 && <div className="tt-legend">
                                <h3>Legenda de disciplinas</h3>
                                <ul>{normalizedData.subjects.map(subject => <li key={subject.id} style={colorStyle(subject.color)}>
                                    <i aria-hidden="true" />{subject.name || subject.shortName}
                                </li>)}</ul>
                            </div>}
                        </div>
                        )}
                    </div>
                </section>
            </div>
        </div>
    );
};

export default TimetableResultView;
