import { describe, expect, it } from 'vitest';
import { matchesSearch } from '../AdminFilters';

describe('admin record search', () => {
    it('combines terms across fields without requiring accents or case matches', () => {
        expect(matchesSearch('  MANHA   revisao ', 'Turno da manhã', 'Revisão')).toBe(true);
        expect(matchesSearch('manhã noite', 'Turno da manhã', null)).toBe(false);
    });

    it('accepts empty queries and missing fields', () => {
        expect(matchesSearch('  ', null, undefined)).toBe(true);
        expect(matchesSearch('abc', undefined, 'ID-ABC-123')).toBe(true);
        expect(matchesSearch('missing', undefined)).toBe(false);
    });
});
