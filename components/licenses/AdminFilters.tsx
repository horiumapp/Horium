import React from 'react';

const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('pt-BR').trim();

export function matchesSearch(query: string, ...fields: (string | null | undefined)[]) {
    const terms = fold(query).split(/\s+/);
    const text = fold(fields.filter(Boolean).join(' '));
    return terms.every(term => text.includes(term));
}

interface FilterProps {
    query: string;
    onQuery: (value: string) => void;
    value: string;
    onValue: (value: string) => void;
    placeholder: string;
    allLabel: string;
    options: { value: string; label: string }[];
}

export function AdminFilters({ query, onQuery, value, onValue, placeholder, allLabel, options }: FilterProps) {
    return <div className="lw-filters">
        <label className="lw-search">
            <span className="material-symbols-outlined" aria-hidden="true">search</span>
            <input type="search" aria-label={placeholder} placeholder={placeholder} value={query} onChange={e => onQuery(e.target.value)} />
        </label>
        <select aria-label={allLabel} value={value} onChange={e => onValue(e.target.value)}>
            <option value="">{allLabel}</option>
            {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        {(query || value) && <button className="lw-refresh" onClick={() => { onQuery(''); onValue(''); }}>Limpar filtros</button>}
    </div>;
}
