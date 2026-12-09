import type { FixedLesson, SetupData } from '../types';
import type { GroupingRule } from './timetableWorker';
import { throwIfGeneratorAborted } from './generatorAbort';
import { normalizeGrouping } from '../utils/scheduleUtils';

type RuleFor = (teacher: string, classroom: string, subject: string) => GroupingRule;
type Demand = Pick<FixedLesson, 'teacherId' | 'classId' | 'subjectId'>;
const pairKey = (l: Demand) => `${l.teacherId}|${l.classId}`;
const slotKey = (l: FixedLesson) => `${l.classId}|${l.day}|${l.slotIndex}`;

export function classReturns(lessons: readonly FixedLesson[]) {
    const groups = new Map<string, FixedLesson[]>();
    for (const l of lessons) {
        const key = `${pairKey(l)}|${l.day}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key)!.push(l);
    }
    const returns: { lesson: FixedLesson; from: number; gap: number }[] = [];
    for (const group of groups.values()) {
        group.sort((a, b) => a.slotIndex - b.slotIndex);
        for (let i = 1; i < group.length; i++) {
            const from = group[i - 1].slotIndex;
            const gap = group[i].slotIndex - from - 1;
            if (gap > 0) returns.push({ lesson: group[i], from, gap });
        }
    }
    return returns;
}

function count(mask: number) {
    mask -= (mask >>> 1) & 0x55555555;
    mask = (mask & 0x33333333) + ((mask >>> 2) & 0x33333333);
    return (((mask + (mask >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}
// All periods between the first and last set bits, including the endpoints.
const span = (mask: number) => mask ? (2 ** (32 - Math.clz32(mask)) - (mask & -mask)) : 0;
const includesRun = (mask: number, length: number) => {
    for (let i = 1; mask && i < length; i++) mask &= mask >>> 1;
    return mask !== 0;
};

export function dailyGroupingIssues(lessons: readonly FixedLesson[], ruleFor: RuleFor) {
    const groups = new Map<string, { mask: number; lessons: FixedLesson[] }>();
    for (const l of lessons) {
        const key = `${l.classId}|${l.subjectId}|${l.day}`;
        const group = groups.get(key) ?? { mask: 0, lessons: [] };
        group.mask |= 1 << l.slotIndex;
        group.lessons.push(l);
        groups.set(key, group);
    }
    const issues = new Map<string, FixedLesson>();
    for (const { mask, lessons: ls } of groups.values()) for (const l of ls) {
        const r = ruleFor(l.teacherId, l.classId, l.subjectId);
        if (ls.length > r.maxDaily || includesRun(mask, r.maxConsecutive + 1) || (!r.allowConsecutive && (mask & (mask >>> 1)))) {
            issues.set(`${pairKey(l)}|${l.subjectId}|${l.day}`, l);
        }
    }
    return issues;
}

function returnCosts(items: ReturnType<typeof classReturns>) {
    const costs = new Map<string, { n: number; worst: number; total: number }>();
    for (const { lesson, gap } of items) {
        const k = `${pairKey(lesson)}|${lesson.day}`, v = costs.get(k) ?? { n: 0, worst: 0, total: 0 };
        v.n++; v.worst = Math.max(v.worst, gap); v.total += gap;
        costs.set(k, v);
    }
    return costs;
}

/** For reprocessing only: yesterday's result is a starting point, never a set of pins.
 * Reject the entire hint if courses, availability, allocation or manual pins have changed. */
export function reusableWeek(data: SetupData, lessons: readonly FixedLesson[], days: string[], width: number, pins: readonly FixedLesson[]) {
    const teachers = new Map(data.teachers.map(t => [t.id, t]));
    const classes = new Map(data.classes.map(c => [c.id, c]));
    const subjects = new Set(data.subjects.map(s => s.id));
    const required = new Map<string, string>();
    for (const t of data.teachers) for (const [s, cs] of Object.entries(t.classAssignments || {})) {
        for (const [c, status] of Object.entries(cs)) if (status === 'OBRIGATORIAMENTE' && !required.has(`${c}|${s}`)) required.set(`${c}|${s}`, t.id);
    }
    const quota = new Map<string, number>();
    for (const c of data.classes) for (const [s, n] of Object.entries(c.lessonsPerSubject || {})) if (n > 0) quota.set(`${c.id}|${s}`, n);
    const cells = new Map<string, FixedLesson>();
    const busy = new Set<string>();
    const load = new Map<string, number>();
    for (const l of lessons) {
        const c = classes.get(l.classId), t = teachers.get(l.teacherId), d = days.indexOf(l.day);
        const a = `${l.classId}|${l.subjectId}`, td = `${l.teacherId}|${d}`, ts = `${td}|${l.slotIndex}`;
        const pos = `${d}-${l.slotIndex}`;
        if (!c || !t || !subjects.has(l.subjectId) || d < 0 || !Number.isInteger(l.slotIndex) || l.slotIndex < 0 || l.slotIndex >= width
            || cells.has(slotKey(l)) || busy.has(ts) || (quota.get(a) ?? 0) <= 0
            || t.availability?.[pos] === 'ND' || c.timeConstraints?.[pos] === 'ND') return false;
        const status = t.classAssignments?.[l.subjectId]?.[c.id];
        if (required.has(a) ? required.get(a) !== t.id : status === 'NÃO' || (status !== 'PODERÁ' && !t.subjects?.includes(l.subjectId))) return false;
        const n = (load.get(td) ?? 0) + 1;
        if (n > (t.dailyLimits?.[d] ?? width)) return false;
        load.set(td, n);
        quota.set(a, quota.get(a)! - 1);
        cells.set(slotKey(l), l);
        busy.add(ts);
    }
    return [...quota.values()].every(n => n === 0) && pins.every(p => {
        const l = cells.get(slotKey(p));
        return l?.subjectId === p.subjectId && l.teacherId === p.teacherId;
    });
}

interface Context {
    data: SetupData;
    days: string[];
    width: number;
    ruleFor: RuleFor;
    pins: Set<string>;
}

interface Room {
    id: string;
    busy: number[];
    claimed: number[];
    units: Unit[];
}
interface TeacherWeek { busy: number[]; nd: number[]; limit: number[] }
interface Pair {
    teacher: TeacherWeek;
    mask: number[];
    maxRun: number;
    maxDaily: number;
    remaining: number;
    // Other already split pairs can keep their existing split on that day during
    // a targeted repair. Previously clean pairs always have an allowance of zero.
    allowance: number[];
}
interface Unit {
    lesson?: FixedLesson;
    pair?: Pair;
    rule: GroupingRule;
    mask: number[];
    sharedSubject?: number[];
    remaining: number;
    shape?: number[];
    joined: boolean;
}
interface Cell { room: Room; day: number; slot: number; bit: number; value?: Unit; domain: Unit[] }

/** Reschedule whole weeks of one or more classes in a private board. A class-period
 * is a variable, with exact weekly quotas for (teacher, class, subject). Reserving
 * the span of a teacher's lessons prevents A–B–A, including across subjects.
 * Outside classes, manual pins and unavailable periods are boundary conditions. */
function solveRooms(ctx: Context, board: FixedLesson[], ids: string[], target: string | undefined, strictShape: boolean, until: number, missing: Demand[]): FixedLesson[] | null {
    const { data, days, width, ruleFor } = ctx;
    const zeros = () => days.map(() => 0);
    const rooms = new Map<string, Room>(ids.map(id => [id, { id, busy: zeros(), claimed: zeros(), units: [] }]));
    const times = new Map<string, TeacherWeek>(data.teachers.map(t => [t.id, {
        busy: zeros(), limit: days.map((_, d) => t.dailyLimits?.[d] ?? width),
        nd: days.map((_, d) => {
            let mask = 0;
            for (let s = 0; s < width; s++) if (t.availability?.[`${d}-${s}`] === 'ND') mask |= 1 << s;
            return mask;
        }),
    }]));
    const units = new Map<string, Unit>(), pairs = new Map<string, Pair>();
    const incumbent = new Map<string, FixedLesson>(), others: FixedLesson[] = [];
    const originals = new Map<Unit, number[]>();
    const outsideRoom = new Map<string, number[]>();
    const addUnit = (l: FixedLesson, room: Room, t: TeacherWeek) => {
        const key = pairKey(l), a = `${key}|${l.subjectId}`;
        let pair = pairs.get(key);
        if (!pair) {
            pair = { teacher: t, mask: zeros(), maxRun: 0, maxDaily: 0, remaining: 0, allowance: zeros() };
            pairs.set(key, pair);
        }
        let unit = units.get(a);
        if (!unit) {
            const rule = ruleFor(l.teacherId, l.classId, l.subjectId);
            unit = { lesson: l, pair, rule, mask: zeros(), joined: false, remaining: 0 };
            units.set(a, unit);
            originals.set(unit, zeros());
            room.units.push(unit);
            pair.maxRun = Math.max(pair.maxRun, rule.maxConsecutive);
            pair.maxDaily = Math.max(pair.maxDaily, rule.maxDaily);
        }
        unit.remaining++;
        pair.remaining++;
        return unit;
    };
    for (const l of board) {
        const room = rooms.get(l.classId), t = times.get(l.teacherId), d = days.indexOf(l.day), bit = 1 << l.slotIndex;
        if (!t || d < 0 || l.slotIndex < 0 || l.slotIndex >= width) return null;
        if (!room) {
            others.push(l);
            t.busy[d] |= bit;
            continue;
        }
        incumbent.set(slotKey(l), l);
        originals.get(addUnit(l, room, t))![d] |= bit;
    }
    for (const demand of missing) {
        const t = times.get(demand.teacherId), room = rooms.get(demand.classId);
        if (!t || !room) return null;
        addUnit({ ...demand, day: '', slotIndex: -1 }, room, t);
    }
    if (target) for (const { lesson, gap } of classReturns(board)) {
        const key = pairKey(lesson), pair = pairs.get(key);
        if (pair && key !== target) pair.allowance[days.indexOf(lesson.day)] += gap;
    }
    const cells: Cell[] = [];
    for (const room of rooms.values()) {
        const classroom = data.classes.find(c => c.id === room.id)!;
        const blocked = days.map((_, d) => {
            let mask = 0;
            for (let s = 0; s < width; s++) if (classroom.timeConstraints?.[`${d}-${s}`] === 'ND') mask |= 1 << s;
            return mask;
        });
        outsideRoom.set(room.id, blocked);
        const subjectMasks = new Map<string, number[]>();
        for (const u of room.units) {
            const l = u.lesson!;
            if (!subjectMasks.has(l.subjectId)) subjectMasks.set(l.subjectId, zeros());
            u.sharedSubject = subjectMasks.get(l.subjectId);
            const raw = (
                normalizeGrouping(data.assignmentGroupings?.[`${pairKey(l)}|${l.subjectId}`]) ||
                normalizeGrouping(data.teacherGroupings?.[l.teacherId]) ||
                normalizeGrouping(data.generalGrouping) ||
                ''
            ).toLowerCase();
            const partition = raw.match(/\b(\d+(?:-\d+)+)\b/)?.[1].split('-').map(Number);
            const doubles = u.rule.requireDouble;
            const shape = doubles && u.remaining % 2 === 0 ? Array<number>(u.remaining / 2).fill(2) : partition;
            const consecutive = doubles || (!!partition && !raw.includes('livre') && !raw.includes('intercalad'));
            if (shape && shape.reduce((a, b) => a + b, 0) === u.remaining) {
                const original = originals.get(u)!;
                const sizes = original.map(count).filter(Boolean).sort((a, b) => b - a);
                const achieved = sizes.join() === [...shape].sort((a, b) => b - a).join() && (!consecutive || original.every(m => span(m) === m));
                if (strictShape || achieved || doubles || pairKey(l) === target) {
                    u.shape = shape;
                    u.joined = consecutive;
                }
            }
            // Same effective exception as the generator for a teacher restricted to 1–2 days.
            const viable = days.filter((_, d) => u.pair!.teacher.limit[d] > 0 && (blocked[d] | u.pair!.teacher.nd[d]) !== 2 ** width - 1).length;
            const needed = Math.ceil(u.pair!.remaining / Math.max(1, viable));
            u.pair!.maxDaily = Math.max(u.pair!.maxDaily, needed);
            if (viable <= 2) u.pair!.maxRun = Math.max(u.pair!.maxRun, needed);
        }
        const free = days.length * width - blocked.reduce((sum, m) => sum + count(m), 0);
        const blanks = free - room.units.reduce((sum, u) => sum + u.remaining, 0);
        if (blanks < 0) return null;
        let blank: Unit | undefined;
        if (blanks) {
            blank = { remaining: blanks, mask: zeros(), joined: false, rule: { maxDaily: width, maxConsecutive: width, requireDouble: false, allowConsecutive: true } };
            room.units.push(blank);
        }
        for (let d = 0; d < days.length; d++) for (let s = 0; s < width; s++) {
            const bit = 1 << s;
            if (blocked[d] & bit) continue;
            const k = `${room.id}|${days[d]}|${s}`, old = incumbent.get(k);
            const hint = old ? units.get(`${pairKey(old)}|${old.subjectId}`) : blank;
            const pin = old && (old.isManual || ctx.pins.has(k)) ? hint : undefined;
            const domain = (pin ? [pin] : room.units).filter(u => !u.pair || !((u.pair.teacher.busy[d] | u.pair.teacher.nd[d]) & bit));
            if (!domain.length) return null;
            if (hint && domain.includes(hint)) domain.sort((a, b) => Number(b === hint) - Number(a === hint));
            cells.push({ room, day: d, slot: s, bit, domain });
        }
    }

    const fits = (u: Unit, c: Cell) => {
        if (!u.remaining) return false;
        const { day: d, bit, room } = c, p = u.pair;
        if (!p) return !(room.claimed[d] & bit);
        const t = p.teacher, old = p.mask[d], next = old | bit, nextSpan = span(next);
        if ((t.busy[d] & bit) || count(t.busy[d]) >= t.limit[d] || count(next) > p.maxDaily) return false;
        if (!p.allowance[d]) {
            if (count(nextSpan) > p.maxRun || (nextSpan & (room.claimed[d] & ~span(old)))) return false;
            const missing = nextSpan & ~next;
            if ((missing & (t.busy[d] | t.nd[d] | outsideRoom.get(room.id)![d])) || count(missing) >= p.remaining) return false;
        } else if ((room.claimed[d] & bit) || includesRun(next, p.maxRun + 1)) return false;
        const sm = u.mask[d] | bit, subject = u.sharedSubject![d] | bit;
        if (count(subject) > u.rule.maxDaily || includesRun(subject, u.rule.maxConsecutive + 1)
            || (!u.rule.allowConsecutive && (subject & (subject >>> 1)))) return false;
        if (u.shape) {
            // At least n lessons on this day require a distinct partition part >= n.
            const n = count(sm);
            const supply = u.shape.filter(size => size >= n).length;
            let used = 1;
            for (let i = 0; i < days.length; i++) if (i !== d && count(u.mask[i]) >= n) used++;
            if (used > supply || (u.joined && (span(sm) & (room.busy[d] & ~u.mask[d])))) return false;
        }
        return true;
    };
    const allUnits = [...rooms.values()].flatMap(r => r.units);
    let nodes = 0;
    const search = (left: number): boolean => {
        if (!left) {
            for (const p of pairs.values()) for (let d = 0; d < days.length; d++) {
                if (count(span(p.mask[d]) & ~p.mask[d]) > p.allowance[d]) return false;
            }
            return allUnits.every(u => !u.joined || u.mask.every(m => m === span(m)));
        }
        if ((++nodes & 31) === 0 && Date.now() >= until) return false;
        let best: Cell | undefined, choices: Unit[] = [];
        const support = new Map<Unit, Cell[]>();
        for (const c of cells) {
            if (c.value) continue;
            const options = c.domain.filter(u => fits(u, c));
            if (!options.length) return false;
            if (!best || options.length < choices.length) { best = c; choices = options; }
            for (const u of options) {
                const list = support.get(u);
                if (list) list.push(c); else support.set(u, [c]);
            }
        }
        for (const u of allUnits) {
            if (!u.remaining) continue;
            const possible = support.get(u);
            if (!possible || possible.length < u.remaining) return false;
            if (possible.length === u.remaining) { best = possible[0]; choices = [u]; }
        }
        const c = best!, { room, day: d, bit } = c;
        for (const u of choices) {
            const p = u.pair, oldClaim = room.claimed[d];
            c.value = u; u.remaining--; u.mask[d] |= bit; room.busy[d] |= bit;
            if (u.sharedSubject) u.sharedSubject[d] |= bit;
            if (p) { p.mask[d] |= bit; p.remaining--; p.teacher.busy[d] |= bit; }
            room.claimed[d] |= p && !p.allowance[d] ? span(p.mask[d]) : bit;
            if (search(left - 1)) return true;
            room.claimed[d] = oldClaim;
            if (p) { p.mask[d] ^= bit; p.remaining++; p.teacher.busy[d] ^= bit; }
            if (u.sharedSubject) u.sharedSubject[d] ^= bit;
            room.busy[d] ^= bit; u.mask[d] ^= bit; u.remaining++; c.value = undefined;
            if (Date.now() >= until) return false;
        }
        return false;
    };
    if (!search(cells.length)) return null;
    const result = others.slice();
    for (const c of cells) {
        const l = c.value?.lesson;
        if (!l) continue;
        const day = days[c.day];
        const old = incumbent.get(`${c.room.id}|${day}|${c.slot}`);
        result.push(old?.teacherId === l.teacherId && old.subjectId === l.subjectId ? old : {
            teacherId: l.teacherId, subjectId: l.subjectId, classId: c.room.id, day, slotIndex: c.slot,
        });
    }
    return result;
}

export async function repairClassReturns(data: SetupData, initial: FixedLesson[], days: string[], width: number,
    ruleFor: RuleFor, pins: readonly FixedLesson[], budgetMs: number,
    options?: { signal?: AbortSignal; yieldEvery?: number; missing?: Demand[] }) {
    let board = initial;
    let missing = options?.missing ?? [];
    const until = Date.now() + budgetMs;
    const ctx: Context = { data, days, width, ruleFor, pins: new Set(pins.map(slotKey)) };
    // The generator represents a day with a 31-bit occupancy mask.
    if (width > 31 || !days.length || data.groupingOptions?.minimizeMovement === false) return board;
    const initialReturns = classReturns(board).sort((a, b) => b.gap - a.gap);
    const trouble = [...new Set([...missing.map(pairKey), ...initialReturns.map(r => pairKey(r.lesson)), ...[...dailyGroupingIssues(board, ruleFor).values()].map(pairKey)])];
    if (!trouble.length) return board;
    const teachersIn = new Map(data.classes.map(c => [c.id, new Set(initial.filter(l => l.classId === c.id).map(l => l.teacherId))]));
    for (const size of [1, 2, 3, 4]) for (const key of trouble) {
        const open = classReturns(board), issues = dailyGroupingIssues(board, ruleFor);
        const hit = missing.find(l => pairKey(l) === key) ?? open.find(r => pairKey(r.lesson) === key)?.lesson ?? [...issues.values()].find(l => pairKey(l) === key);
        if (!hit) continue;
        if (Date.now() >= until) return board;
        const { classId: id, teacherId } = hit;
        const mine = teachersIn.get(id)!;
        const neighbors = [...teachersIn].filter(([other]) => other !== id).map(([other, ts]) => ({
            id: other, affinity: Number(ts.has(teacherId)) * 10 + [...mine].filter(t => ts.has(t)).length,
        })).sort((a, b) => b.affinity - a.affinity);
        if (size > teachersIn.size) continue;
        const sets = size === 1 ? [[id]] : size === 2 ? neighbors.map(n => [id, n.id])
            : size === 3 ? neighbors.slice(0, 5).flatMap((a, i) => neighbors.slice(i + 1, 7).map(b => [id, a.id, b.id]))
            : [[id, ...neighbors.slice(0, 3).map(n => n.id)]];
        const sliceEnd = Math.min(until, Date.now() + (size === 1 ? 250 : 600));
        let solved = false;
        for (const ids of sets) {
            if (Date.now() >= sliceEnd) break;
            for (const strict of (size === 1 ? [true, false] : [false])) {
                if (Date.now() >= until) return board;
                if (options?.yieldEvery) await new Promise<void>(resolve => setTimeout(resolve, 0));
                throwIfGeneratorAborted(options?.signal);
                const next = solveRooms(ctx, board, ids, strict ? undefined : key, strict,
                    Math.min(sliceEnd, Date.now() + (size === 1 ? 100 : 150)), missing.filter(l => ids.includes(l.classId)));
                if (!next) continue;
                // Never trade this teacher's return for another one. This also covers
                // previously split pairs admitted as boundary conditions in targeted mode.
                const before = returnCosts(open), after = returnCosts(classReturns(next));
                if ([...after].some(([k, v]) => { const b = before.get(k); return !b || v.n > b.n || v.worst > b.worst || v.total > b.total; })) continue;
                if ([...dailyGroupingIssues(next, ruleFor)].some(([k, l]) => !issues.has(k) || key === pairKey(l))) continue;
                board = next;
                missing = missing.filter(l => !ids.includes(l.classId));
                solved = true; break;
            }
            if (solved) break;
        }
    }
    return board;
}
