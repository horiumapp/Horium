import React, { useEffect, useState } from 'react';
import { supabase } from '../../services/supabaseClient';
import { toPublicError } from '../../utils/publicError';
import { AdminFilters, matchesSearch } from './AdminFilters';

type AuditRow = { id: string; created_at: string; action: string; table_name: string; record_id: string | null; user_id: string | null };
const actionLabels: Record<string, string> = { INSERT: 'Criação', UPDATE: 'Atualização', DELETE: 'Exclusão' };
const label = (action: string) => actionLabels[action] ?? action;

const PAGE_SIZE = 50;

export function AdminAudit() {
    const [rows, setRows] = useState<AuditRow[]>([]);
    const [page, setPage] = useState(0);
    const [total, setTotal] = useState(0);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [revision, setRevision] = useState(0);
    const [query, setQuery] = useState('');
    const [action, setAction] = useState('');
    const [tableFilter, setTableFilter] = useState('');
    useEffect(() => {
        let current = true;
        const load = async () => {
            setLoading(true);
            setError('');
            try {
                const from = page * PAGE_SIZE;
                const to = from + PAGE_SIZE - 1;
                let req = supabase.from('audit_logs')
                    .select('id, created_at, action, table_name, record_id, user_id', { count: 'exact' })
                    .order('created_at', { ascending: false })
                    .range(from, to);
                if (tableFilter) {
                    req = req.eq('table_name', tableFilter);
                }
                const result = await req;
                if (result.error) throw result.error;
                if (current) {
                    const data = result.data ?? [];
                    setRows(data);
                    setTotal(typeof result.count === 'number' ? result.count : data.length);
                }
            } catch (e) {
                if (current) setError(toPublicError(e, 'Não foi possível carregar a auditoria.'));
            } finally {
                if (current) setLoading(false);
            }
        };
        void load();
        return () => { current = false; };
    }, [revision, tableFilter, page]);
    const filtered = rows.filter(r => (!action || r.action === action) && matchesSearch(query, r.table_name, r.user_id, r.record_id, r.action, label(r.action)));
    const actions = [...new Set([...rows.map(r => r.action), ...(action ? [action] : [])])].sort();
    return <section className="lw-surface overflow-hidden">
        <div className="lw-heading">
            <div><h2>Histórico de auditoria</h2><p>{total > 0 ? `${total} registros encontrados (${PAGE_SIZE} por página).` : 'Eventos registrados em ordem cronológica reversa.'}</p></div>
            <div className="flex flex-wrap items-center gap-2">
                <select
                    aria-label="Filtrar por tabela"
                    value={tableFilter}
                    onChange={(e) => { setPage(0); setTableFilter(e.target.value); }}
                    className="h-9 rounded-lg border border-gray-200 bg-white px-2.5 text-xs font-semibold text-gray-700 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-200"
                >
                    <option value="">Todas as tabelas</option>
                    <option value="licenses">Licenças (licenses)</option>
                    <option value="schedules">Horários (schedules)</option>
                    <option value="admin_users">Administradores (admin_users)</option>
                    <option value="tickets">Chamados (tickets)</option>
                </select>
                <button disabled={loading} onClick={() => setRevision(n => n + 1)} className="lw-refresh"><span className="material-symbols-outlined text-base" aria-hidden="true">refresh</span>Atualizar</button>
            </div>
        </div>
        <AdminFilters query={query} onQuery={setQuery} value={action} onValue={setAction} allLabel="Todas as ações" placeholder="Buscar por tabela, registro ou usuário" options={actions.map(value => ({ value, label: label(value) }))} />
        {loading ? <p role="status" className="lw-empty">Carregando auditoria...</p> : error ? <p role="alert" className="lw-empty">{error}</p> :
            !filtered.length ? <p className="lw-empty">{rows.length ? 'Nenhum evento corresponde aos filtros.' : 'Nenhum evento registrado.'}</p> :
            <div className="overflow-x-auto"><table className="w-full text-left">
                <thead><tr>{['Data e hora', 'Ação', 'Tabela', 'Registro', 'Usuário'].map(h => <th className="py-3" key={h} scope="col">{h}</th>)}</tr></thead>
                <tbody>{filtered.map(row => <tr key={row.id}>
                    <td className="py-4 whitespace-nowrap">{new Date(row.created_at).toLocaleString('pt-BR')}</td><td>{label(row.action)}</td>
                    <td>{row.table_name}</td><td>{row.record_id || '—'}</td><td>{row.user_id || '—'}</td>
                </tr>)}</tbody>
            </table></div>}
        {!error && total > PAGE_SIZE && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-gray-200 px-5 py-3 text-xs font-medium text-gray-600 dark:border-gray-700 dark:text-gray-300">
                <span>
                    Página {page + 1} de {Math.max(1, Math.ceil(total / PAGE_SIZE))} · {total} registros
                </span>
                <div className="flex items-center gap-2">
                    <button
                        type="button"
                        disabled={loading || page === 0}
                        onClick={() => setPage(p => Math.max(0, p - 1))}
                        className="rounded-lg border border-gray-200 bg-white px-3 py-1.5 font-semibold hover:bg-gray-50 disabled:opacity-50 dark:border-gray-700 dark:bg-gray-800 dark:hover:bg-gray-700"
                    >
                        Anterior
                    </button>
                    <button
                        type="button"
                        disabled={loading || (page + 1) * PAGE_SIZE >= total}
                        onClick={() => setPage(p => p + 1)}
                        className="rounded-lg border border-gray-200 bg-white px-3 py-1.5 font-semibold hover:bg-gray-50 disabled:opacity-50 dark:border-gray-700 dark:bg-gray-800 dark:hover:bg-gray-700"
                    >
                        Próxima
                    </button>
                </div>
            </div>
        )}
    </section>;
}
