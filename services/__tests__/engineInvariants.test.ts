import { describe, expect, it } from 'vitest';
import { runGeneratorEngine } from '../timetableWorker';
import { FixedLesson, SetupData } from '../../types';

const days = ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta'];

function baseSetup(overrides: Partial<SetupData> = {}): SetupData {
  return {
    institution: { name: 'Escola Teste', logo: null },
    weekConfig: {
      activeDays: days,
      startHour: 7,
      startMinute: 0,
      durationMinute: 50,
      lessonsPerDayGlobal: 5,
      intervals: [],
    },
    schedule: days.map(day => ({
      day,
      slots: Array.from({ length: 5 }, (_, i) => ({
        id: `${day}-${i}`,
        start: `${7 + i}:00`,
        end: `${7 + i}:50`,
        type: 'AULA' as const,
      })),
    })),
    subjects: [
      { id: 's1', name: 'Matemática', shortName: 'MAT', color: '#1259bd' },
      { id: 's2', name: 'Português', shortName: 'POR', color: '#0d9488' },
    ],
    classes: [
      {
        id: 'c1',
        name: '8º A',
        subjects: ['s1', 's2'],
        lessonsPerSubject: { s1: 4, s2: 3 },
      },
    ],
    teachers: [
      {
        id: 't1',
        name: 'Ana',
        subjects: ['s1'],
        classAssignments: { s1: { c1: 'OBRIGATORIAMENTE' } },
      },
      {
        id: 't2',
        name: 'Bruno',
        subjects: ['s2'],
        classAssignments: { s2: { c1: 'OBRIGATORIAMENTE' } },
      },
    ],
    groupingOptions: {
      minimizeMovement: true,
      clusterLessons: true,
      distributionType: 'consecutive',
      doubleLessons: 'allowed',
      maxWindows: 2,
      syncLunch: false,
    },
    generalGrouping: 'Agrupar no máximo 2 aulas por dia SEGUIDAS',
    fixedLessons: [],
    ...overrides,
  } as SetupData;
}

function assertNoDoubleBooking(lessons: FixedLesson[]) {
  const classSlots = new Set<string>();
  const teacherSlots = new Set<string>();
  for (const lesson of lessons) {
    const classKey = `${lesson.classId}|${lesson.day}|${lesson.slotIndex}`;
    const teacherKey = `${lesson.teacherId}|${lesson.day}|${lesson.slotIndex}`;
    expect(classSlots.has(classKey)).toBe(false);
    expect(teacherSlots.has(teacherKey)).toBe(false);
    classSlots.add(classKey);
    teacherSlots.add(teacherKey);
  }
}

describe('Engine invariants', () => {
  it('não aloca o mesmo professor ou turma no mesmo horário', async () => {
    const result = await runGeneratorEngine(baseSetup());
    assertNoDoubleBooking(result.fixedLessons);
    expect(result.failures.length).toBe(0);
    expect(result.fixedLessons.length).toBe(7);
  });

  it('respeita disponibilidade ND do professor', async () => {
    const availability: Record<string, 'ND'> = {};
    for (let d = 0; d < 5; d++) {
      for (let s = 0; s < 5; s++) {
        if (!(d === 0 && s < 2)) availability[`${d}-${s}`] = 'ND';
      }
    }
    const result = await runGeneratorEngine(baseSetup({
      teachers: [
        {
          id: 't1',
          name: 'Ana',
          subjects: ['s1'],
          classAssignments: { s1: { c1: 'OBRIGATORIAMENTE' } },
          availability,
        },
        {
          id: 't2',
          name: 'Bruno',
          subjects: ['s2'],
          classAssignments: { s2: { c1: 'OBRIGATORIAMENTE' } },
        },
      ],
      classes: [
        {
          id: 'c1',
          name: '8º A',
          subjects: ['s1', 's2'],
          lessonsPerSubject: { s1: 2, s2: 2 },
        },
      ],
    } as any));

    const anaLessons = result.fixedLessons.filter(l => l.teacherId === 't1');
    for (const lesson of anaLessons) {
      expect(lesson.day).toBe('Segunda');
      expect(lesson.slotIndex).toBeLessThan(2);
    }
    assertNoDoubleBooking(result.fixedLessons);
  });

  it('preserva aulas pinadas (isManual)', async () => {
    const pinned = {
      classId: 'c1',
      subjectId: 's1',
      teacherId: 't1',
      day: 'Quarta',
      slotIndex: 2,
      isManual: true,
    };
    const result = await runGeneratorEngine(baseSetup({
      pinnedLessons: [pinned],
      fixedLessons: [pinned],
    }));

    const kept = result.fixedLessons.find(l =>
      l.classId === 'c1' && l.day === 'Quarta' && l.slotIndex === 2 && l.teacherId === 't1' && l.subjectId === 's1'
    );
    expect(kept).toBeTruthy();
    assertNoDoubleBooking(result.fixedLessons);
  });

  it('cenário sem professor elegível gera diagnóstico NO_TEACHER', async () => {
    const result = await runGeneratorEngine(baseSetup({
      teachers: [
        {
          id: 't2',
          name: 'Bruno',
          subjects: ['s2'],
          classAssignments: { s2: { c1: 'OBRIGATORIAMENTE' } },
        },
      ],
      classes: [
        {
          id: 'c1',
          name: '8º A',
          subjects: ['s1', 's2'],
          lessonsPerSubject: { s1: 3, s2: 2 },
        },
      ],
    } as any));

    const noTeacher = result.failures.filter(f => f.reason === 'NO_TEACHER' && f.subjectId === 's1');
    expect(noTeacher.length).toBeGreaterThan(0);
    expect(noTeacher[0].details).toMatch(/professor elegível|Matemática/i);
    expect(noTeacher[0].suggestions?.length).toBeGreaterThan(0);
  });

  it('cenário impossível (carga > slots) identifica incompleto com diagnóstico', async () => {
    const result = await runGeneratorEngine(baseSetup({
      classes: [
        {
          id: 'c1',
          name: '8º A',
          subjects: ['s1'],
          lessonsPerSubject: { s1: 30 },
        },
      ],
      teachers: [
        {
          id: 't1',
          name: 'Ana',
          subjects: ['s1'],
          classAssignments: { s1: { c1: 'OBRIGATORIAMENTE' } },
        },
      ],
      subjects: [{ id: 's1', name: 'Matemática', shortName: 'MAT', color: '#1259bd' }],
    } as any));

    expect(result.fixedLessons.length).toBeLessThan(30);
    expect(result.failures.length).toBeGreaterThan(0);
    expect(result.failures.some(f => f.details && f.details.length > 20)).toBe(true);
    assertNoDoubleBooking(result.fixedLessons);
  });

  it('encaixa a última aula trocando o professor preso em outra turma', async () => {
    const only = ['Segunda'];
    const result = await runGeneratorEngine(baseSetup({
      weekConfig: {
        activeDays: only,
        startHour: 7,
        startMinute: 0,
        durationMinute: 50,
        lessonsPerDayGlobal: 2,
        intervals: [],
      },
      schedule: only.map(day => ({
        day,
        slots: [0, 1].map(i => ({
          id: `${day}-${i}`,
          start: `${7 + i}:00`,
          end: `${8 + i}:00`,
          type: 'AULA' as const,
        })),
      })),
      subjects: [
        { id: 'por', name: 'Português', shortName: 'POR', color: '#1259bd' },
        { id: 'mat', name: 'Matemática', shortName: 'MAT', color: '#0d9488' },
        { id: 'lin', name: 'Linguagem', shortName: 'LIN', color: '#b45309' },
        { id: 'geo', name: 'Geografia', shortName: 'GEO', color: '#0f766e' },
      ],
      classes: [
        { id: 'a', name: '3º', subjects: ['por', 'mat'], lessonsPerSubject: { por: 1, mat: 1 } },
        { id: 'b', name: '2º', subjects: ['lin', 'geo'], lessonsPerSubject: { lin: 1, geo: 1 } },
      ],
      teachers: [
        {
          id: 'aline',
          name: 'Aline',
          subjects: ['por', 'lin'],
          classAssignments: {
            por: { a: 'OBRIGATORIAMENTE' },
            lin: { b: 'OBRIGATORIAMENTE' },
          },
        },
        {
          id: 'jack',
          name: 'Jack',
          subjects: ['mat'],
          availability: { '0-1': 'ND' },
          classAssignments: { mat: { a: 'OBRIGATORIAMENTE' } },
        },
        {
          id: 'vitoria',
          name: 'Vitória',
          subjects: ['geo'],
          availability: { '0-0': 'ND' },
          classAssignments: { geo: { b: 'OBRIGATORIAMENTE' } },
        },
      ],
      generalGrouping: 'Agrupar no máximo 2 aulas por dia SEGUIDAS',
    } as any));

    expect(result.failures).toHaveLength(0);
    expect(result.fixedLessons).toHaveLength(4);
    assertNoDoubleBooking(result.fixedLessons);
    const at = (classId: string, slot: number) => result.fixedLessons.find(lesson => lesson.classId === classId && lesson.slotIndex === slot);
    expect(at('a', 0)?.teacherId).toBe('jack');
    expect(at('a', 1)?.teacherId).toBe('aline');
    expect(at('b', 0)?.teacherId).toBe('aline');
    expect(at('b', 1)?.teacherId).toBe('vitoria');
  });

  it('resolve o ciclo em que o ocupante também não pode ir ao buraco', async () => {
    const only = ['Segunda'];
    const result = await runGeneratorEngine(baseSetup({
      weekConfig: {
        activeDays: only,
        startHour: 7,
        startMinute: 0,
        durationMinute: 50,
        lessonsPerDayGlobal: 3,
        intervals: [],
      },
      schedule: only.map(day => ({
        day,
        slots: [0, 1, 2].map(i => ({
          id: `${day}-${i}`,
          start: `${7 + i}:00`,
          end: `${8 + i}:00`,
          type: 'AULA' as const,
        })),
      })),
      subjects: [
        { id: 'soc', name: 'Sociologia', shortName: 'SOC', color: '#1259bd' },
        { id: 'his', name: 'História', shortName: 'HIS', color: '#0d9488' },
        { id: 'ing', name: 'Inglês', shortName: 'ING', color: '#b45309' },
      ],
      classes: [
        { id: 'a', name: '1º', subjects: ['soc', 'his', 'ing'], lessonsPerSubject: { soc: 1, his: 1, ing: 1 } },
      ],
      teachers: [
        {
          id: 'gleugila',
          name: 'Gleugila',
          subjects: ['soc'],
          availability: { '0-0': 'ND', '0-2': 'ND' },
          classAssignments: { soc: { a: 'OBRIGATORIAMENTE' } },
        },
        {
          id: 'pastar',
          name: 'Pastar',
          subjects: ['his'],
          availability: { '0-2': 'ND' },
          classAssignments: { his: { a: 'OBRIGATORIAMENTE' } },
        },
        {
          id: 'rogerio',
          name: 'Rogerio',
          subjects: ['ing'],
          classAssignments: { ing: { a: 'OBRIGATORIAMENTE' } },
        },
      ],
      generalGrouping: 'Agrupar no máximo 2 aulas por dia SEGUIDAS',
    } as any));

    expect(result.failures).toHaveLength(0);
    expect(result.fixedLessons).toHaveLength(3);
    assertNoDoubleBooking(result.fixedLessons);
    const at = (slot: number) => result.fixedLessons.find(lesson => lesson.slotIndex === slot);
    expect(at(0)?.teacherId).toBe('pastar');
    expect(at(1)?.teacherId).toBe('gleugila');
    expect(at(2)?.teacherId).toBe('rogerio');
  });
});
