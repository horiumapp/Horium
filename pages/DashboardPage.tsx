import React, { useState } from 'react';
import { Modal } from '../components/ui/Modal';
import { Button } from '../components/ui/Button';
import { SetupData } from '../types';
import { ScheduleList } from '../components/dashboard/ScheduleList';
import { TicketModal } from '../components/dashboard/TicketModal';
import { DeletedSchedulesModal } from '../components/dashboard/DeletedSchedulesModal';
import { TimetableArt } from '../components/dashboard/TimetableArt';
import '../components/dashboard/dashboard.css';

const WHATSAPP_SUPPORT_URL = `https://wa.me/5597999572377?text=${encodeURIComponent('Olá! Preciso de suporte no Horium.')}`;

interface DashboardPageProps {
  displayName?: string;
  onNewSchedule: () => void;
  onOpenLicenses: () => void;
  schedules: SetupData[];
  onEditSchedule: (schedule: SetupData) => void;
  onDeleteSchedule: (id: string) => void;
  onDuplicateSchedule: (schedule: SetupData) => void;
  onViewSolutions: (schedule: SetupData) => void;
  activeLicenseStatus: string;
  isAdmin?: boolean;
  onRefreshSchedules?: () => void;
}

const DashboardPage: React.FC<DashboardPageProps> = ({
  displayName,
  onNewSchedule,
  onOpenLicenses,
  schedules,
  onEditSchedule,
  onDeleteSchedule,
  onDuplicateSchedule,
  onViewSolutions,
  activeLicenseStatus,
  isAdmin,
  onRefreshSchedules
}) => {
  const [isWhatsAppModalOpen, setIsWhatsAppModalOpen] = useState(false);
  const [isTicketModalOpen, setIsTicketModalOpen] = useState(false);
  const [isDeletedModalOpen, setIsDeletedModalOpen] = useState(false);

  const quickActions = [
    { icon: 'workspace_premium', label: 'Gerenciar licenças', detail: 'Acesso e pagamentos', onClick: onOpenLicenses },
    { icon: 'confirmation_number', label: 'Abrir chamado', detail: 'Solicitar atendimento', onClick: () => setIsTicketModalOpen(true) },
    { icon: 'chat', label: 'Suporte via WhatsApp', detail: 'Contato com a equipe', onClick: () => setIsWhatsAppModalOpen(true) },
    { icon: 'restore_from_trash', label: 'Horários excluídos', detail: 'Consultar e restaurar', onClick: () => setIsDeletedModalOpen(true) },
  ];

  const completedSchedules = schedules.filter(schedule => schedule.status === 'Finalizado').length;
  const isLicenseApproved = activeLicenseStatus === 'Aprovado';
  const licenseLabels: Record<string, string> = { Aprovado: 'Ativa', Aguardando: 'Em análise', under_review: 'Em análise', pending: 'Pendente', rejected: 'Recusada', 'Sem Licença': 'Sem licença' };
  const today = new Date();
  const greeting = today.getHours() < 12 ? 'Bom dia' : today.getHours() < 18 ? 'Boa tarde' : 'Boa noite';
  const firstName = typeof displayName === 'string' ? displayName.trim().split(/\s+/)[0] : '';

  const metrics = [
    {
      label: 'Grades cadastradas',
      value: schedules.length,
      detail: 'Planejamentos da escola',
      icon: 'calendar_month',
      tone: 'cobalt',
    },
    {
      label: 'Grades finalizadas',
      value: completedSchedules,
      detail: 'Prontas para consulta',
      icon: 'task_alt',
      tone: 'mint',
    },
    {
      label: 'Licença da conta',
      value: licenseLabels[activeLicenseStatus] || activeLicenseStatus || 'Sem licença',
      detail: isLicenseApproved ? 'Acesso liberado' : 'Situação do acesso',
      icon: 'workspace_premium',
      tone: 'violet',
      isStatus: true,
    },
  ];

  return (
    <div className="horium-dashboard">
      <div className="hd-wrap">
        <header className="hd-header">
          <div><h1>{greeting}{firstName ? `, ${firstName.charAt(0).toLocaleUpperCase('pt-BR')}${firstName.slice(1)}` : ''}!</h1><p>Aqui está o resumo do seu planejamento escolar.</p></div>
          <div className="hd-date"><span aria-hidden="true" className="material-symbols-outlined">calendar_today</span>{today.toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' })}</div>
        </header>
        <section className="hd-hero" aria-labelledby="hd-hero-title">
          <TimetableArt/>
          <div className="hd-hero-copy">
            <h2 id="hd-hero-title">Planeje sua próxima grade.</h2>
            <p>Organize turmas, professores e disciplinas em um só horário.</p>
            <button className="hd-create" type="button" onClick={onNewSchedule}><span aria-hidden="true" className="material-symbols-outlined">add</span>Criar novo horário</button>
          </div>
        </section>
        <section aria-label="Resumo da conta" className="hd-metrics">
          {metrics.map(metric => (
            <article key={metric.label} className="hd-metric">
              <span aria-hidden="true" className={`hd-icon material-symbols-outlined hd-${metric.tone}`}>{metric.icon}</span>
              <div><h3>{metric.label}</h3><strong className={metric.isStatus ? 'hd-license-value' : undefined}>{metric.value}</strong><p>{metric.detail}</p></div>
            </article>
          ))}
        </section>

        <div className="hd-lower">
        <section aria-labelledby="schedules-heading" className="hd-panel">
          <div className="hd-section-heading">
            <h2 id="schedules-heading">Planejamentos recentes</h2>
            <p>Acesse as grades da sua escola.</p>
          </div>

          {schedules.length > 0 ? (
            <ScheduleList
              schedules={schedules}
              onEdit={onEditSchedule}
              onDelete={onDeleteSchedule}
              onDuplicate={onDuplicateSchedule}
              onViewSolutions={onViewSolutions}
              activeLicenseStatus={activeLicenseStatus}
              isAdmin={isAdmin}
            />
          ) : (
            <div className="hd-empty">
              <span aria-hidden="true" className="hd-empty-symbol material-symbols-outlined">calendar_month</span>
              <h3>Nenhuma grade por aqui ainda</h3>
              <p>Crie seu primeiro horário para começar o planejamento.</p>
              <button type="button" onClick={onNewSchedule}>Criar primeiro horário <span aria-hidden="true" className="material-symbols-outlined">arrow_forward</span></button>
            </div>
          )}
        </section>
        <section aria-label="Ações rápidas" className="hd-panel hd-quick">
          <div className="hd-section-heading"><h2>Ações rápidas</h2></div>
          {quickActions.map(action => <button key={action.label} type="button" onClick={action.onClick}>
            <span aria-hidden="true" className="hd-icon material-symbols-outlined">{action.icon}</span>
            <span><strong>{action.label}</strong><small>{action.detail}</small></span>
            <span aria-hidden="true" className="hd-chevron material-symbols-outlined">chevron_right</span>
          </button>)}
        </section>
        </div>
      </div>

      <Modal isOpen={isWhatsAppModalOpen} onClose={() => setIsWhatsAppModalOpen(false)} size="md">
        <div className="p-6 sm:p-7">
          <div className="flex items-center gap-3.5">
            <div className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-blue-50 text-primary dark:bg-blue-500/15 dark:text-blue-300">
              <span className="material-symbols-outlined text-2xl">support_agent</span>
            </div>
            <div>
              <p className="text-xs font-bold uppercase tracking-[0.12em] text-primary dark:text-blue-300">Central de ajuda</p>
              <h3 className="mt-0.5 text-xl font-bold tracking-tight text-slate-900 dark:text-white">Horium · Suporte</h3>
            </div>
          </div>
          <div className="my-6 flex flex-col items-center gap-4 rounded-2xl border border-slate-200 bg-slate-50 p-5 text-center dark:border-slate-700 dark:bg-slate-800/60 sm:flex-row sm:text-left">
            <div className="flex size-14 shrink-0 items-center justify-center rounded-2xl bg-emerald-500 text-white shadow-sm shadow-emerald-500/20">
              <span className="material-symbols-outlined text-2xl">chat</span>
            </div>
            <div className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">
              Fale com a equipe pelo WhatsApp no número
              <a
                href={WHATSAPP_SUPPORT_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-1 inline-flex items-center gap-1.5 text-lg font-bold tracking-tight text-slate-900 underline-offset-4 hover:text-emerald-600 hover:underline dark:text-white dark:hover:text-emerald-400"
              >
                (97) 99957-2377
                <span aria-hidden="true" className="material-symbols-outlined text-base">open_in_new</span>
              </a>
            </div>
          </div>
          <div className="flex flex-wrap justify-end gap-3">
            <Button variant="secondary" onClick={() => setIsWhatsAppModalOpen(false)}>Fechar</Button>
            <a
              href={WHATSAPP_SUPPORT_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-700"
            >
              <span aria-hidden="true" className="material-symbols-outlined text-base">chat</span>
              Abrir WhatsApp
            </a>
          </div>
        </div>
      </Modal>

      <TicketModal isOpen={isTicketModalOpen} onClose={() => setIsTicketModalOpen(false)} />

      <DeletedSchedulesModal
        isOpen={isDeletedModalOpen}
        onClose={() => setIsDeletedModalOpen(false)}
        onRestore={() => onRefreshSchedules?.()}
      />
    </div>
  );
};

export default DashboardPage;
