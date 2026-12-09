import writeXlsxFile, { Row, Cell } from 'write-excel-file/browser';
import { saveAs } from 'file-saver';
import { SetupData } from '../types';
import { DAYS_OF_WEEK } from '../constants';
import { ensureScheduleSlots } from './scheduleService';
import { teacherColorMap } from '../utils/teacherColors';

/**
 * Formats a color string to valid 6-digit hex (#RRGGBB)
 */
export const excelText = (value: unknown) => {
    const text = String(value ?? '');
    return /^(?:\s*[=+\-@]|[\t\r\n])/.test(text) ? `'${text}` : text;
};

export const sanitizeFileName = (name: string, fallback = 'Horário'): string => {
    const cleaned = name
        .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    return cleaned || fallback;
};

export const sanitizeSheetName = (rawName: string, usedLowerNames: Set<string>, fallbackIndex: number): string => {
    const cleaned = rawName
        .replace(/[\\/*?:[\]]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    const base = (cleaned || `Dia ${fallbackIndex + 1}`).slice(0, 31);
    let candidate = base;
    let suffix = 1;
    while (usedLowerNames.has(candidate.toLowerCase())) {
        const tag = ` ${fallbackIndex + 1}${suffix > 1 ? `_${suffix}` : ''}`;
        candidate = `${base.slice(0, Math.max(1, 31 - tag.length))}${tag}`;
        suffix++;
    }
    usedLowerNames.add(candidate.toLowerCase());
    return candidate;
};

const formatHexColor = (color?: string, fallback = '#FFFFFF'): string => {
    if (!color) return fallback;
    const clean = color.replace('#', '').trim();
    if (clean.length === 3) {
        return `#${clean[0]}${clean[0]}${clean[1]}${clean[1]}${clean[2]}${clean[2]}`;
    }
    if (clean.length === 6) {
        return `#${clean}`;
    }
    return fallback;
};

/**
 * Computes contrast text color (black or white) based on background luminance
 */
const getContrastTextColor = (hexColor: string): string => {
    const hex = hexColor.replace('#', '');
    if (hex.length === 6) {
        const r = parseInt(hex.substring(0, 2), 16);
        const g = parseInt(hex.substring(2, 4), 16);
        const b = parseInt(hex.substring(4, 6), 16);
        const yiq = (r * 299 + g * 587 + b * 114) / 1000;
        return yiq >= 150 ? '#000000' : '#FFFFFF';
    }
    return '#FFFFFF';
};

/**
 * Service to handle Export to Excel (XLSX) with styling
 */
export const excelService = {
    /**
     * Helper to convert HEX color to ARGB (maintained for backward compatibility)
     */
    hexToARGB: (hex: string) => {
        if (!hex) return 'FFFFFFFF';
        return 'FF' + hex.replace('#', '').toUpperCase();
    },

    /**
     * Generates a styled Excel for the specified view mode (TEACHER or CLASS)
     */
    exportEntityView: async (viewMode: 'TEACHER' | 'CLASS', selectedId: string, data: SetupData) => {
        const normalizedData = ensureScheduleSlots(data);
        const activeDays = normalizedData.weekConfig?.activeDays && normalizedData.weekConfig.activeDays.length > 0
            ? normalizedData.weekConfig.activeDays
            : DAYS_OF_WEEK;

        const entityName = viewMode === 'CLASS'
            ? normalizedData.classes.find(c => c.id === selectedId)?.name
            : normalizedData.teachers.find(t => t.id === selectedId)?.name;

        const totalCols = 1 + activeDays.length;

        // Title row (Row 1)
        const titleRow: Row = [
            {
                value: excelText(`HORÁRIO - ${entityName || 'GERAL'}`),
                fontWeight: 'bold',
                fontSize: 16,
                textColor: '#136DEC',
                align: 'center',
                alignVertical: 'center',
                columnSpan: totalCols,
                height: 40,
            },
            ...Array(totalCols - 1).fill(null)
        ];

        // Empty spacing row (Row 2)
        const emptyRow: Row = [
            {
                value: '',
                columnSpan: totalCols,
                height: 12,
            },
            ...Array(totalCols - 1).fill(null)
        ];

        // Header row (Row 3)
        const headerRow: Row = [
            {
                value: 'HORA',
                fontWeight: 'bold',
                textColor: '#FFFFFF',
                backgroundColor: '#136DEC',
                align: 'center',
                alignVertical: 'center',
                borderColor: '#000000',
                borderStyle: 'thin',
                height: 25,
            },
            ...activeDays.map(day => ({
                value: excelText(day),
                fontWeight: 'bold' as const,
                textColor: '#FFFFFF',
                backgroundColor: '#136DEC',
                align: 'center' as const,
                alignVertical: 'center' as const,
                borderColor: '#000000',
                borderStyle: 'thin' as const,
                height: 25,
            }))
        ];

        const lessons = normalizedData.schedule?.[0]?.slots?.filter(s => s.type === 'AULA') || [];
        const teacherColors = teacherColorMap(normalizedData.teachers);

        const lessonRows: Row[] = lessons.map((lesson, idx) => {
            const timeCell: Cell = {
                value: excelText(`${lesson.start} - ${lesson.end}\n${idx + 1}ª AULA`),
                fontWeight: 'bold',
                align: 'center',
                alignVertical: 'center',
                wrap: true,
                borderColor: '#000000',
                borderStyle: 'thin',
                height: 45,
                fontSize: 10,
            };

            const dayCells: Cell[] = activeDays.map(day => {
                const lessonData = normalizedData.fixedLessons?.find(fl =>
                    fl.day === day &&
                    fl.slotIndex === idx &&
                    (viewMode === 'CLASS' ? fl.classId === selectedId : fl.teacherId === selectedId)
                );

                if (lessonData) {
                    const subject = normalizedData.subjects.find(s => s.id === lessonData.subjectId);
                    const otherEntity = viewMode === 'CLASS'
                        ? normalizedData.teachers.find(t => t.id === lessonData.teacherId)?.name
                        : normalizedData.classes.find(c => c.id === lessonData.classId)?.name;

                    const subjectName = subject?.shortName || subject?.name || '';
                    const entityLabel = otherEntity ? `\n(${otherEntity})` : '';
                    const bgColor = formatHexColor(teacherColors.get(lessonData.teacherId), '#FFFFFF');
                    const textColor = getContrastTextColor(bgColor);

                    return {
                        value: excelText(`${subjectName}${entityLabel}`),
                        align: 'center',
                        alignVertical: 'center',
                        wrap: true,
                        backgroundColor: bgColor,
                        textColor: textColor,
                        fontWeight: 'bold',
                        fontSize: 9,
                        borderColor: '#000000',
                        borderStyle: 'thin',
                    };
                }

                return {
                    value: '-',
                    align: 'center',
                    alignVertical: 'center',
                    backgroundColor: '#F9FAFB',
                    textColor: '#9CA3AF',
                    borderColor: '#000000',
                    borderStyle: 'thin',
                };
            });

            return [timeCell, ...dayCells];
        });

        const columns = [
            { width: 15 },
            ...activeDays.map(() => ({ width: 20 }))
        ];

        const blob = await writeXlsxFile([titleRow, emptyRow, headerRow, ...lessonRows], {
            sheet: 'Horário',
            columns,
        }).toBlob();

        const safeEntityName = sanitizeFileName(entityName || 'Geral', 'Geral');
        saveAs(blob, `Horário - ${safeEntityName}.xlsx`);
    },

    /**
     * Gera um único Excel da semana, com uma planilha para cada dia.
     */
    exportWeeklyView: async (data: SetupData) => {
        const normalizedData = ensureScheduleSlots(data);
        const activeDays = normalizedData.weekConfig?.activeDays && normalizedData.weekConfig.activeDays.length > 0
            ? normalizedData.weekConfig.activeDays
            : DAYS_OF_WEEK;
        const sortedClasses = [...normalizedData.classes].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
        const totalCols = 1 + sortedClasses.length;
        const lessons = normalizedData.schedule?.[0]?.slots?.filter(s => s.type === 'AULA') || [];
        const teacherColors = teacherColorMap(normalizedData.teachers);
        const columns = [
            { width: 15 },
            ...sortedClasses.map(() => ({ width: 18 }))
        ];
        const usedSheetNames = new Set<string>();

        const sheets = activeDays.map((dayName, dayIndex) => {
            const titleRow: Row = [
                {
                    value: excelText(`HORÁRIO - ${dayName.toUpperCase()}`),
                    fontWeight: 'bold',
                    fontSize: 16,
                    textColor: '#136DEC',
                    align: 'center',
                    alignVertical: 'center',
                    columnSpan: totalCols,
                    height: 40,
                },
                ...Array(totalCols - 1).fill(null)
            ];

            const emptyRow: Row = [
                {
                    value: '',
                    columnSpan: totalCols,
                    height: 12,
                },
                ...Array(totalCols - 1).fill(null)
            ];

            const headerRow: Row = [
                {
                    value: 'HORA',
                    fontWeight: 'bold',
                    textColor: '#FFFFFF',
                    backgroundColor: '#136DEC',
                    align: 'center',
                    alignVertical: 'center',
                    borderColor: '#000000',
                    borderStyle: 'thin',
                    height: 25,
                },
                ...sortedClasses.map(c => ({
                    value: excelText(c.name),
                    fontWeight: 'bold' as const,
                    textColor: '#FFFFFF',
                    backgroundColor: '#136DEC',
                    align: 'center' as const,
                    alignVertical: 'center' as const,
                    borderColor: '#000000',
                    borderStyle: 'thin' as const,
                    height: 25,
                }))
            ];

            const lessonRows: Row[] = lessons.map((lesson, idx) => {
                const timeCell: Cell = {
                    value: excelText(`${lesson.start} - ${lesson.end}\n${idx + 1}ª AULA`),
                    fontWeight: 'bold',
                    align: 'center',
                    alignVertical: 'center',
                    wrap: true,
                    borderColor: '#000000',
                    borderStyle: 'thin',
                    height: 45,
                    fontSize: 10,
                };

                const classCells: Cell[] = sortedClasses.map(cls => {
                    const lessonData = normalizedData.fixedLessons?.find(fl =>
                        fl.day === dayName &&
                        fl.slotIndex === idx &&
                        fl.classId === cls.id
                    );

                    if (lessonData) {
                        const subject = normalizedData.subjects.find(s => s.id === lessonData.subjectId);
                        const teacher = normalizedData.teachers.find(t => t.id === lessonData.teacherId);

                        const subjectName = subject?.shortName || subject?.name || '';
                        const teacherName = teacher?.name ? `\n(${teacher.name})` : '';
                        const bgColor = formatHexColor(teacherColors.get(lessonData.teacherId), '#FFFFFF');
                        const textColor = getContrastTextColor(bgColor);

                        return {
                            value: excelText(`${subjectName}${teacherName}`),
                            align: 'center' as const,
                            alignVertical: 'center' as const,
                            wrap: true,
                            backgroundColor: bgColor,
                            textColor: textColor,
                            fontWeight: 'bold' as const,
                            fontSize: 9,
                            borderColor: '#000000',
                            borderStyle: 'thin' as const,
                        };
                    }

                    return {
                        value: '-',
                        align: 'center' as const,
                        alignVertical: 'center' as const,
                        backgroundColor: '#F9FAFB',
                        textColor: '#9CA3AF',
                        borderColor: '#000000',
                        borderStyle: 'thin' as const,
                    };
                });

                return [timeCell, ...classCells];
            });

            const sheetName = sanitizeSheetName(dayName || `Dia ${dayIndex + 1}`, usedSheetNames, dayIndex);

            return {
                data: [titleRow, emptyRow, headerRow, ...lessonRows],
                sheet: sheetName,
                columns,
                orientation: 'landscape' as const,
            };
        });

        const blob = await writeXlsxFile(sheets).toBlob();
        saveAs(blob, 'Horário - Semana.xlsx');
    }
};
