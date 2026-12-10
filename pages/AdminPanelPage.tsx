import React, { useState, useEffect } from 'react';
import { adminLicenseService, AdminLicense, getSafeHttpsUrl, isPdfReceipt } from '../services/adminLicenseService';
import { ticketService, TicketData } from '../services/ticketService';
import { Button } from '../components/ui/Button';
import { Modal } from '../components/ui/Modal';
import { toPublicError } from '../utils/publicError';
import { isSupabaseStorageHost } from '../utils/safeMedia';
import { addBusinessMonths, businessToday, formatBusinessDate, inferPlanDurationMonths } from '../utils/businessDate';
import { AdminAudit } from '../components/licenses/AdminAudit';
import { AdminFilters, matchesSearch } from '../components/licenses/AdminFilters';
import '../components/licenses/LicenseWorkspace.css';

interface AdminPanelPageProps {
    onBack: () => void;
}

export const AdminPanelPage: React.FC<AdminPanelPageProps> = ({ onBack }) => {
    const [activeTab, setActiveTab] = useState<'licenses' | 'tickets' | 'audit'>('licenses');
    const [licenseQuery, setLicenseQuery] = useState('');
    const [licenseStatus, setLicenseStatus] = useState('');
    const [ticketQuery, setTicketQuery] = useState('');
    const [ticketStatus, setTicketStatus] = useState('');
    const [ticketError, setTicketError] = useState('');

    const PAGE_SIZE = 50;

    // Licenses State
    const [licenses, setLicenses] = useState<AdminLicense[]>([]);
    const [licensePage, setLicensePage] = useState(0);
    const [licenseTotal, setLicenseTotal] = useState(0);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    // Tickets State
    const [tickets, setTickets] = useState<TicketData[]>([]);
    const [ticketPage, setTicketPage] = useState(0);
    const [ticketTotal, setTicketTotal] = useState(0);
    const [loadingTickets, setLoadingTickets] = useState(false);
    const [updatingTicketId, setUpdatingTicketId] = useState<string | null>(null);

    // Approval Modal States
    const [selectedLicense, setSelectedLicense] = useState<AdminLicense | null>(null);
    const [validUntilInput, setValidUntilInput] = useState(() => addBusinessMonths(businessToday(), 6));
    const [isApproving, setIsApproving] = useState(false);
    const [viewingReceiptUrl, setViewingReceiptUrl] = useState<string | null>(null);

    const fetchLicenses = async (page = licensePage) => {
        setError(null);
        setLoading(true);
        try {
            const { items, total } = await adminLicenseService.getLicensesPage(PAGE_SIZE, page * PAGE_SIZE);
            setLicenses(items);
            setLicenseTotal(total);
        } catch (err: any) {
            console.error(err);
            setError(toPublicError(err, 'Falha ao buscar as licenças. Verifique se a sua conta é de administrador.'));
        } finally {
            setLoading(false);
        }
    };

    const fetchTickets = async (page = ticketPage) => {
        setTicketError('');
        setLoadingTickets(true);
        try {
            const { items, total } = await ticketService.getTicketsPage(PAGE_SIZE, page * PAGE_SIZE);
            setTickets(items);
            setTicketTotal(total);
        } catch (err: any) {
            console.error(err);
            setTicketError(toPublicError(err, 'Não foi possível carregar os chamados.'));
        } finally {
            setLoadingTickets(false);
        }
    };

    useEffect(() => {
        void fetchLicenses(licensePage);
    }, [licensePage]);

    useEffect(() => {
        void fetchTickets(ticketPage);
    }, [ticketPage]);

    const handleApproveSubmit = async () => {
        if (!selectedLicense) return;
        if (!validUntilInput || validUntilInput < businessToday()) {
            alert('Informe uma data de validade válida (hoje ou futura).');
            return;
        }

        try {
            setIsApproving(true);
            await adminLicenseService.approveLicense(selectedLicense.id, validUntilInput);

            // Update local state without refetching from DB to be faster
            setLicenses(prev => prev.map(lic =>
                lic.id === selectedLicense.id
                    ? { ...lic, payment_status: 'Aprovado', valid_until: validUntilInput }
                    : lic
            ));

            setSelectedLicense(null); // Close modal
        } catch (err: any) {
            alert(toPublicError(err, 'Não foi possível aprovar a licença.'));
        } finally {
            setIsApproving(false);
        }
    };

    const handleRejectLicense = async (id: string, email: string) => {
        if (!window.confirm(`Rejeitar a solicitação de licença de ${email}? O usuário será notificado e poderá enviar um novo comprovante.`)) {
            return;
        }

        try {
            await adminLicenseService.rejectLicense(id);
            setLicenses(prev => prev.map(lic =>
                lic.id === id
                    ? { ...lic, payment_status: 'Rejeitado', valid_until: '' }
                    : lic
            ));
        } catch (err: any) {
            alert(toPublicError(err, 'Não foi possível rejeitar a licença.'));
        }
    };

    const handleDeleteLicense = async (id: string, email: string) => {
        if (!window.confirm(`Deseja realmente EXCLUIR permanentemente esta licença de ${email}? Esta ação não pode ser desfeita.`)) {
            return;
        }

        try {
            await adminLicenseService.deleteLicense(id);
            setLicenses(prev => prev.filter(lic => lic.id !== id));
            setLicenseTotal(prev => Math.max(0, prev - 1));
            if (licenses.length === 1 && licensePage > 0) {
                setLicensePage(p => Math.max(0, p - 1));
            }
        } catch (err: any) {
            alert(toPublicError(err, 'Não foi possível excluir a licença.'));
        }
    };

    const handleUpdateTicketStatus = async (ticketId: string, status: 'aberto' | 'em_andamento' | 'fechado') => {
        try {
            setUpdatingTicketId(ticketId);
            await ticketService.updateTicketStatus(ticketId, status);
            setTickets(prev => prev.map(t => t.id === ticketId ? { ...t, status } : t));
        } catch (err: any) {
            alert(toPublicError(err, 'Não foi possível atualizar o chamado.'));
        } finally {
            setUpdatingTicketId(null);
        }
    };

    const formatCurrency = (value: number) => {
        return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(value);
    };

    const formatDate = (dateString: string | null | undefined) => formatBusinessDate(dateString, '-');

    const handleOpenReceipt = async (urlOrPath: string) => {
        if (!urlOrPath) return;

        try {
            const signedUrl = await adminLicenseService.getReceiptSignedUrl(urlOrPath);
            const safeUrl = getSafeHttpsUrl(signedUrl);

            if (safeUrl && isSupabaseStorageHost(safeUrl)) {
                setViewingReceiptUrl(safeUrl);
                return;
            }
        } catch (e) {
            console.error("Erro ao gerar URL segura do comprovante:", e);
        }

        alert("Não foi possível carregar o comprovante com segurança. O caminho ou link é inválido.");
    };

    const handleOpenTicketAttachment = async (urlOrPath: string) => {
        if (!urlOrPath) return;

        try {
            const signedUrl = await ticketService.getAttachmentSignedUrl(urlOrPath);
            const safeUrl = getSafeHttpsUrl(signedUrl);

            if (safeUrl && isSupabaseStorageHost(safeUrl)) {
                setViewingReceiptUrl(safeUrl);
                return;
            }
        } catch (e) {
            console.error("Erro ao gerar URL segura do anexo:", e);
        }

        alert("Não foi possível carregar o anexo do chamado com segurança.");
    };

    const pendingLicensesCount = licenses.filter(l => l.payment_status === 'Aguardando' || l.payment_status === 'under_review').length;

    const waitingLabel = (createdAt?: string) => {
        if (!createdAt) return null;
        const created = new Date(createdAt);
        if (Number.isNaN(created.getTime())) return null;
        const days = Math.floor((Date.now() - created.getTime()) / 86400000);
        if (days <= 0) return 'Chegou hoje';
        if (days === 1) return 'Há 1 dia';
        return `Há ${days} dias`;
    };
    const openTicketsCount = tickets.filter(t => t.status === 'aberto' || t.status === 'em_andamento').length;
    const statusLabel = (value: string) => value === 'under_review' ? 'Aguardando' : value;
    const licenseStatuses = [...new Set([...licenses.map(l => statusLabel(l.payment_status)), ...(licenseStatus ? [licenseStatus] : [])])].sort();
    const visibleLicenses = licenses.filter(l => (!licenseStatus || statusLabel(l.payment_status) === licenseStatus) &&
        matchesSearch(licenseQuery, l.id, l.user_email, l.schedule_name, l.payment_method));
    const visibleTickets = tickets.filter(t => (!ticketStatus || t.status === ticketStatus) &&
        matchesSearch(ticketQuery, t.id, t.userId, t.userEmail, t.subject, t.description));

    return (
        <div className="license-workspace flex-1 min-h-[calc(100vh-64px)] overflow-y-auto">
            <div className="lw-shell">

                {/* Header */}
                <header className="lw-mast">
                    <button className="lw-back" onClick={onBack}><span aria-hidden="true" className="material-symbols-outlined text-base">arrow_back</span>Voltar</button>
                    <h1 className="lw-title">Área administrativa</h1>
                    <p>Analise solicitações de licença, acompanhe chamados e consulte o histórico de alterações.</p>
                </header>

                {/* Navigation Tabs */}
                <nav aria-label="Seções administrativas" className="lw-tabs">
                    <button
                        onClick={() => setActiveTab('licenses')}
                        aria-pressed={activeTab === 'licenses'}
                    >
                        <span className="material-symbols-outlined text-lg">workspace_premium</span>
                        Licenças
                        {pendingLicensesCount > 0 && (
                            <span className="lw-count" title="Licenças aguardando aprovação">
                                {pendingLicensesCount}
                            </span>
                        )}
                    </button>
                    <button
                        onClick={() => setActiveTab('tickets')}
                        aria-pressed={activeTab === 'tickets'}
                    >
                        <span className="material-symbols-outlined text-lg">support_agent</span>
                        Chamados
                        {openTicketsCount > 0 && (
                            <span className="lw-count" title="Chamados em aberto">
                                {openTicketsCount}
                            </span>
                        )}
                    </button>
                    <button onClick={() => setActiveTab('audit')} aria-pressed={activeTab === 'audit'}>
                        <span aria-hidden="true" className="material-symbols-outlined text-lg">history</span>Auditoria
                    </button>
                </nav>
                {activeTab === 'audit' && <AdminAudit />}

                {/* TAB 1: LICENSES */}
                {activeTab === 'licenses' && (
                    <section className="lw-surface overflow-hidden">
                        <div className="lw-heading">
                            <h2>Solicitações de licença</h2>
                            <button
                                onClick={() => void fetchLicenses(licensePage)}
                                disabled={loading}
                                className="lw-refresh"
                            >
                                <span className={`material-symbols-outlined text-sm ${loading ? 'animate-spin' : ''}`}>refresh</span>
                                Atualizar
                            </button>
                        </div>
                        <AdminFilters query={licenseQuery} onQuery={setLicenseQuery} value={licenseStatus} onValue={setLicenseStatus}
                            placeholder="Buscar por e-mail, horário ou ID" allLabel="Todos os status" options={licenseStatuses.map(value => ({ value, label: value }))} />
                        {!error && <div className={`overflow-x-auto ${loading || !visibleLicenses.length ? 'lw-table-empty' : ''}`}>
                            <table className="w-full text-left border-collapse text-sm">
                                <thead className="bg-gray-50 dark:bg-gray-800/60 text-gray-500 dark:text-gray-400 font-semibold border-b border-gray-200 dark:border-gray-700 uppercase text-[11px] tracking-wider">
                                    <tr>
                                        <th className="px-5 py-3">Usuário</th>
                                        <th className="px-5 py-3">Horário Vinculado</th>
                                        <th className="px-5 py-3 text-center">Data</th>
                                        <th className="px-5 py-3 text-center">Turmas</th>
                                        <th className="px-5 py-3 text-center">Valor / Forma</th>
                                        <th className="px-5 py-3 text-center">Comprovante</th>
                                        <th className="px-5 py-3 text-center">Status</th>
                                        <th className="px-5 py-3 text-center">Validade Atual</th>
                                        <th className="px-5 py-3 text-right">Ações</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
                                    {loading ? (
                                        <tr>
                                            <td colSpan={9} className="text-center py-12 text-gray-400">
                                                <span className="material-symbols-outlined animate-spin text-3xl mb-2 text-primary">progress_activity</span>
                                                <p>Carregando licenças...</p>
                                            </td>
                                        </tr>
                                    ) : visibleLicenses.length === 0 ? (
                                        <tr>
                                            <td colSpan={9} className="text-center py-12 text-gray-400">
                                                <span className="material-symbols-outlined text-4xl mb-2 text-gray-300">inbox</span>
                                                <p>{licenses.length ? 'Nenhuma licença corresponde aos filtros.' : 'Nenhuma licença encontrada.'}</p>
                                            </td>
                                        </tr>
                                    ) : (
                                        visibleLicenses.map((lic) => {
                                            const isPending = lic.payment_status === 'Aguardando' || lic.payment_status === 'under_review';

                                            return (
                                                <tr key={lic.id} className="hover:bg-gray-50/80 dark:hover:bg-gray-800/40 transition-colors">
                                                    <td className="px-5 py-4 font-medium text-gray-900 dark:text-white">
                                                        {lic.user_email || 'Email não disponível'}
                                                    </td>
                                                    <td className="px-5 py-4 text-gray-600 dark:text-gray-300">
                                                        {lic.schedule_name ? (
                                                            <span className="inline-flex items-center gap-1.5 font-medium">
                                                                <span className="material-symbols-outlined text-xs text-primary">calendar_month</span>
                                                                {lic.schedule_name}
                                                            </span>
                                                        ) : (
                                                            <span className="text-xs text-gray-400 italic">Sem horário vinculado</span>
                                                        )}
                                                    </td>
                                                    <td className="px-5 py-4 text-center text-gray-600 dark:text-gray-400">
                                                        {formatDate(lic.payment_date)}
                                                    </td>
                                                    <td className="px-5 py-4 text-center text-lg">{lic.classes_amount}</td>
                                                    <td className="px-5 py-4 text-center">
                                                        <div className="flex flex-col items-center">
                                                            <span className="font-bold text-primary">{formatCurrency(lic.value_paid)}</span>
                                                            <span className="text-xs text-gray-400">{lic.payment_method}</span>
                                                        </div>
                                                    </td>
                                                    <td className="px-5 py-4 text-center">
                                                        {lic.receipt_url ? (
                                                            <button
                                                                onClick={() => handleOpenReceipt(lic.receipt_url)}
                                                                className="inline-flex items-center gap-1 px-3 py-1.5 bg-blue-50 dark:bg-blue-900/30 text-primary dark:text-blue-300 rounded-lg font-bold text-xs hover:bg-blue-100 transition-colors border border-blue-200 dark:border-blue-700 shadow-sm"
                                                                title="Ver comprovante anexado"
                                                            >
                                                                <span className="material-symbols-outlined text-[16px]">receipt_long</span>
                                                                Ver
                                                            </button>
                                                        ) : (
                                                            <span className="text-xs text-gray-400 italic">Sem anexo</span>
                                                        )}
                                                    </td>
                                                    <td className="px-5 py-4 text-center">
                                                        <span className={`px-3 py-1 rounded-full text-xs font-bold uppercase tracking-wider inline-flex items-center gap-1
                                                            ${isPending ? 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200' : lic.payment_status === 'Aprovado' ? 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-200' : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200'}
                                                        `}>
                                                            <span className="material-symbols-outlined text-[14px]">
                                                                {isPending ? 'hourglass_empty' : lic.payment_status === 'Aprovado' ? 'check_circle' : 'info'}
                                                            </span>
                                                            {statusLabel(lic.payment_status)}
                                                        </span>
                                                        {isPending && waitingLabel(lic.created_at) && (
                                                            <p className={`mt-1 text-[10px] font-bold ${
                                                                Math.floor((Date.now() - new Date(lic.created_at).getTime()) / 86400000) >= 2
                                                                    ? 'text-red-600'
                                                                    : 'text-gray-500'
                                                            }`}>
                                                                {waitingLabel(lic.created_at)} · prazo de 2 dias úteis
                                                            </p>
                                                        )}
                                                    </td>
                                                    <td className="px-5 py-4 text-center font-medium text-gray-600 dark:text-gray-400">
                                                        {formatDate(lic.valid_until)}
                                                    </td>
                                                    <td className="px-5 py-4 text-right">
                                                        <div className="flex justify-end items-center gap-2">
                                                            {isPending ? (
                                                                <>
                                                                    <Button
                                                                        onClick={() => {
                                                                            setSelectedLicense(lic);
                                                                            const months = inferPlanDurationMonths(Number(lic.value_paid) || 0, Number(lic.classes_amount) || 1);
                                                                            setValidUntilInput(addBusinessMonths(businessToday(), months));
                                                                        }}
                                                                        className="bg-green-600 hover:bg-green-700 text-white shadow-md rounded-xl text-sm"
                                                                    >
                                                                        Aprovar
                                                                    </Button>
                                                                    <Button
                                                                        variant="danger"
                                                                        onClick={() => handleRejectLicense(lic.id, lic.user_email)}
                                                                        className="rounded-xl text-sm"
                                                                    >
                                                                        Rejeitar
                                                                    </Button>
                                                                </>
                                                            ) : (
                                                                <span className="text-sm text-gray-500">{lic.payment_status === 'Aprovado' ? 'Já aprovado' : lic.payment_status === 'Rejeitado' ? 'Rejeitado' : '—'}</span>
                                                            )}
                                                            <button
                                                                onClick={() => handleDeleteLicense(lic.id, lic.user_email)}
                                                                className="bg-red-50 hover:bg-red-100 text-red-600 p-2 rounded-lg transition-colors border border-red-100"
                                                                title="Excluir licença permanentemente"
                                                            >
                                                                <span className="material-symbols-outlined text-xl">delete</span>
                                                            </button>
                                                        </div>
                                                    </td>
                                                </tr>
                                            );
                                        })
                                    )}
                                </tbody>
                            </table>
                        </div>}

                        {!error && licenseTotal > PAGE_SIZE && (
                            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-gray-200 px-5 py-3 text-xs font-medium text-gray-600 dark:border-gray-700 dark:text-gray-300">
                                <span>
                                    Página {licensePage + 1} de {Math.max(1, Math.ceil(licenseTotal / PAGE_SIZE))} · {licenseTotal} registros
                                </span>
                                <div className="flex items-center gap-2">
                                    <button
                                        type="button"
                                        disabled={loading || licensePage === 0}
                                        onClick={() => setLicensePage(p => Math.max(0, p - 1))}
                                        className="rounded-lg border border-gray-200 bg-white px-3 py-1.5 font-semibold hover:bg-gray-50 disabled:opacity-50 dark:border-gray-700 dark:bg-gray-800 dark:hover:bg-gray-700"
                                    >
                                        Anterior
                                    </button>
                                    <button
                                        type="button"
                                        disabled={loading || (licensePage + 1) * PAGE_SIZE >= licenseTotal}
                                        onClick={() => setLicensePage(p => p + 1)}
                                        className="rounded-lg border border-gray-200 bg-white px-3 py-1.5 font-semibold hover:bg-gray-50 disabled:opacity-50 dark:border-gray-700 dark:bg-gray-800 dark:hover:bg-gray-700"
                                    >
                                        Próxima
                                    </button>
                                </div>
                            </div>
                        )}

                        {error && (
                            <div className="p-8 bg-red-50 text-red-600 flex flex-col items-center gap-4 border border-red-200 text-center">
                                <span className="material-symbols-outlined text-5xl">warning</span>
                                <span className="font-bold text-lg">{error}</span>
                                <Button onClick={() => void fetchLicenses(licensePage)} variant="secondary" className="border-red-300 text-red-700 mt-4">Tentar novamente</Button>
                            </div>
                        )}
                    </section>
                )}

                {/* TAB 2: SUPPORT TICKETS */}
                {activeTab === 'tickets' && (
                    <section className="lw-surface overflow-hidden">
                        <div className="lw-heading">
                            <h2>Chamados de suporte</h2>
                            <button
                                onClick={() => void fetchTickets(ticketPage)}
                                disabled={loadingTickets}
                                className="lw-refresh"
                            >
                                <span className={`material-symbols-outlined text-sm ${loadingTickets ? 'animate-spin' : ''}`}>refresh</span>
                                Atualizar
                            </button>
                        </div>

                        <AdminFilters query={ticketQuery} onQuery={setTicketQuery} value={ticketStatus} onValue={setTicketStatus}
                            placeholder="Buscar por usuário, assunto ou descrição" allLabel="Todos os status"
                            options={[{ value: 'aberto', label: 'Aberto' }, { value: 'em_andamento', label: 'Em andamento' }, { value: 'fechado', label: 'Fechado' }]} />
                        {ticketError ? <p role="alert" className="lw-empty">{ticketError}</p> : <div className={`overflow-x-auto ${loadingTickets || !visibleTickets.length ? 'lw-table-empty' : ''}`}>
                            <table className="w-full text-left border-collapse text-sm">
                                <thead className="bg-gray-50 dark:bg-gray-800/60 text-gray-500 dark:text-gray-400 font-semibold border-b border-gray-200 dark:border-gray-700 uppercase text-[11px] tracking-wider">
                                    <tr>
                                        <th className="px-5 py-3">Data</th>
                                        <th className="px-5 py-3">Usuário</th>
                                        <th className="px-5 py-3">Assunto</th>
                                        <th className="px-5 py-3">Descrição</th>
                                        <th className="px-5 py-3 text-center">Anexo</th>
                                        <th className="px-5 py-3 text-center">Status</th>
                                        <th className="px-5 py-3 text-right">Gerenciar Status</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
                                    {loadingTickets ? (
                                        <tr>
                                            <td colSpan={7} className="text-center py-12 text-gray-400">
                                                <span className="material-symbols-outlined animate-spin text-3xl mb-2 text-primary">progress_activity</span>
                                                <p>Carregando chamados...</p>
                                            </td>
                                        </tr>
                                    ) : visibleTickets.length === 0 ? (
                                        <tr>
                                            <td colSpan={7} className="text-center py-12 text-gray-400">
                                                <span className="material-symbols-outlined text-4xl mb-2 text-gray-300">inbox</span>
                                                <p>{tickets.length ? 'Nenhum chamado corresponde aos filtros.' : 'Nenhum chamado de suporte registrado.'}</p>
                                            </td>
                                        </tr>
                                    ) : (
                                        visibleTickets.map((t) => {
                                            const isUpdating = updatingTicketId === t.id;

                                            return (
                                                <tr key={t.id} className="hover:bg-gray-50/80 dark:hover:bg-gray-800/40 transition-colors">
                                                    <td className="px-5 py-4 text-gray-600 dark:text-gray-400 text-xs">
                                                        {formatDate(t.createdAt)}
                                                    </td>
                                                    <td className="px-5 py-4 font-medium text-gray-900 dark:text-white">
                                                        {t.userEmail || 'Usuário Autenticado'}
                                                    </td>
                                                    <td className="px-5 py-4 font-bold text-gray-800 dark:text-gray-200">
                                                        {t.subject}
                                                    </td>
                                                    <td className="px-5 py-4 text-gray-600 dark:text-gray-300 max-w-xs break-words text-xs">
                                                        {t.description}
                                                    </td>
                                                    <td className="px-5 py-4 text-center">
                                                        {t.imageUrl ? (
                                                            <button
                                                                onClick={() => handleOpenTicketAttachment(t.imageUrl!)}
                                                                className="inline-flex items-center gap-1 px-3 py-1.5 bg-blue-50 dark:bg-blue-900/30 text-primary dark:text-blue-300 rounded-lg font-bold text-xs hover:bg-blue-100 transition-colors border border-blue-200 dark:border-blue-700 shadow-sm"
                                                                title="Visualizar anexo seguro"
                                                            >
                                                                <span className="material-symbols-outlined text-[16px]">attach_file</span>
                                                                Ver
                                                            </button>
                                                        ) : (
                                                            <span className="text-xs text-gray-400 italic">Sem anexo</span>
                                                        )}
                                                    </td>
                                                    <td className="px-5 py-4 text-center">
                                                        <span className={`px-3 py-1 rounded-full text-xs font-bold uppercase tracking-wider inline-flex items-center gap-1
                                                            ${t.status === 'aberto' ? 'bg-amber-100 text-amber-800 border border-amber-200' :
                                                              t.status === 'em_andamento' ? 'bg-blue-100 text-blue-800 border border-blue-200' :
                                                              'bg-green-100 text-green-800 border border-green-200'}
                                                        `}>
                                                            <span className="material-symbols-outlined text-[14px]">
                                                                {t.status === 'aberto' ? 'help_outline' : t.status === 'em_andamento' ? 'hourglass_top' : 'check_circle'}
                                                            </span>
                                                            {t.status === 'aberto' ? 'Aberto' : t.status === 'em_andamento' ? 'Em Andamento' : 'Fechado'}
                                                        </span>
                                                    </td>
                                                    <td className="px-5 py-4 text-right">
                                                        <select
                                                            aria-label={`Alterar status: ${t.subject}`}
                                                            disabled={isUpdating}
                                                            value={t.status}
                                                            onChange={(e) => handleUpdateTicketStatus(t.id!, e.target.value as any)}
                                                            className="text-xs font-bold bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-600 rounded-lg px-2 py-1.5 outline-none focus:border-primary"
                                                        >
                                                            <option value="aberto">Aberto</option>
                                                            <option value="em_andamento">Em Andamento</option>
                                                            <option value="fechado">Resolvido / Fechado</option>
                                                        </select>
                                                    </td>
                                                </tr>
                                            );
                                        })
                                    )}
                                </tbody>
                            </table>
                        </div>}
                        {!ticketError && ticketTotal > PAGE_SIZE && (
                            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-gray-200 px-5 py-3 text-xs font-medium text-gray-600 dark:border-gray-700 dark:text-gray-300">
                                <span>
                                    Página {ticketPage + 1} de {Math.max(1, Math.ceil(ticketTotal / PAGE_SIZE))} · {ticketTotal} chamados
                                </span>
                                <div className="flex items-center gap-2">
                                    <button
                                        type="button"
                                        disabled={loadingTickets || ticketPage === 0}
                                        onClick={() => setTicketPage(p => Math.max(0, p - 1))}
                                        className="rounded-lg border border-gray-200 bg-white px-3 py-1.5 font-semibold hover:bg-gray-50 disabled:opacity-50 dark:border-gray-700 dark:bg-gray-800 dark:hover:bg-gray-700"
                                    >
                                        Anterior
                                    </button>
                                    <button
                                        type="button"
                                        disabled={loadingTickets || (ticketPage + 1) * PAGE_SIZE >= ticketTotal}
                                        onClick={() => setTicketPage(p => p + 1)}
                                        className="rounded-lg border border-gray-200 bg-white px-3 py-1.5 font-semibold hover:bg-gray-50 disabled:opacity-50 dark:border-gray-700 dark:bg-gray-800 dark:hover:bg-gray-700"
                                    >
                                        Próxima
                                    </button>
                                </div>
                            </div>
                        )}
                    </section>
                )}

            </div>

            {/* Approval Modal */}
            {selectedLicense && (
                <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[100] flex items-center justify-center p-4 animate-in fade-in duration-200">
                    <div className="lw-surface w-full max-w-md overflow-hidden" role="dialog" aria-modal="true" aria-label="Aprovar licença">
                        <div className="bg-[#152c52] p-5 text-white flex justify-between items-center">
                            <h2 className="text-xl font-bold flex items-center gap-2">
                                <span className="material-symbols-outlined">verified</span>
                                Aprovar Licença
                            </h2>
                            <button aria-label="Fechar" onClick={() => setSelectedLicense(null)} className="hover:bg-white/10 rounded-full p-1 transition-colors">
                                <span className="material-symbols-outlined">close</span>
                            </button>
                        </div>

                        <div className="p-6 space-y-5">
                            <div className="bg-blue-50 dark:bg-blue-950/40 p-4 rounded-xl text-blue-900 dark:text-blue-200">
                                <p className="text-sm">Você está prestes a aprovar a licença de <strong>{selectedLicense.classes_amount} turmas</strong> para o cliente:</p>
                                <p className="font-black text-lg mt-1">{selectedLicense.user_email}</p>
                            </div>

                            <div className="space-y-2">
                                <label htmlFor="approval-expiry" className="text-sm font-bold text-gray-700 dark:text-gray-300 ml-1">Válido até</label>
                                <input
                                    id="approval-expiry"
                                    type="date"
                                    value={validUntilInput}
                                    onChange={(e) => setValidUntilInput(e.target.value)}
                                    className="w-full h-12 rounded-xl px-4 border-2 border-gray-200 dark:border-gray-700 focus:border-green-500 focus:ring-4 focus:ring-green-500/10 font-bold bg-white dark:bg-gray-800 outline-none transition-all"
                                />
                                <p className="text-xs text-gray-500 ml-1 mt-1">A validade sugerida considera a duração do plano.</p>
                            </div>
                        </div>

                        <div className="p-5 bg-gray-50 dark:bg-gray-800/50 border-t border-gray-100 dark:border-gray-800 flex justify-end gap-3">
                            <Button variant="ghost" onClick={() => setSelectedLicense(null)} className="text-gray-600" disabled={isApproving}>
                                Cancelar
                            </Button>
                            <Button onClick={handleApproveSubmit} className="px-6" disabled={isApproving}>
                                {isApproving ? 'Processando...' : 'Confirmar Aprovação'}
                            </Button>
                        </div>
                    </div>
                </div>
            )}

            {/* Receipt / Attachment Preview Modal */}
            <Modal
                isOpen={!!viewingReceiptUrl}
                onClose={() => setViewingReceiptUrl(null)}
                size="lg"
            >
                <div className="p-6 space-y-4">
                    <div className="flex justify-between items-center border-b border-gray-200 dark:border-gray-700 pb-3">
                        <h3 className="text-lg font-bold flex items-center gap-2 text-gray-800 dark:text-white">
                            <span className="material-symbols-outlined text-primary">visibility</span>
                            Visualizador de Documento / Anexo
                        </h3>
                        {viewingReceiptUrl && getSafeHttpsUrl(viewingReceiptUrl) && (
                            <a
                                href={getSafeHttpsUrl(viewingReceiptUrl)!}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-xs text-primary font-bold hover:underline flex items-center gap-1"
                            >
                                Abrir em nova aba
                                <span className="material-symbols-outlined text-xs">open_in_new</span>
                            </a>
                        )}
                    </div>

                    <div className="max-h-[65vh] overflow-auto flex items-center justify-center bg-gray-100 dark:bg-gray-800 rounded-xl p-2">
                        {(() => {
                            const safeUrl = getSafeHttpsUrl(viewingReceiptUrl);
                            if (!safeUrl) return null;

                            return isPdfReceipt(safeUrl) ? (
                                <iframe
                                    src={safeUrl}
                                    title="Visualização PDF"
                                    className="w-full h-[500px] rounded-lg border-0"
                                    sandbox=""
                                />
                            ) : (
                                <img
                                    src={safeUrl}
                                    alt="Anexo"
                                    className="max-h-[500px] w-auto object-contain rounded-lg shadow-md"
                                />
                            );
                        })()}
                    </div>

                    <div className="flex justify-end pt-2">
                        <Button variant="secondary" onClick={() => setViewingReceiptUrl(null)}>
                            Fechar
                        </Button>
                    </div>
                </div>
            </Modal>
        </div>
    );
};

export default AdminPanelPage;

