import React from 'react';
import { SetupData } from '../../types';
import { safeInstitutionLogo } from '../../utils/safeMedia';

interface ScheduleListProps {
  schedules: SetupData[];
  onEdit: (schedule: SetupData) => void;
  onDelete: (id: string) => void;
  onDuplicate: (schedule: SetupData) => void;
  onViewSolutions: (schedule: SetupData) => void;
  activeLicenseStatus?: string;
  isAdmin?: boolean;
}

function timestamp(value?: string) {
  const parsed = value ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) ? parsed : undefined;
}

function lastActivity(schedule: SetupData) {
  return timestamp(schedule.updatedAt) ?? timestamp(schedule.createdAt) ?? -Infinity;
}

function Icon({name}: {name: string}) {
  return <span aria-hidden="true" className="material-symbols-outlined">{name}</span>;
}

export function ScheduleList({ schedules, onEdit, onDelete, onDuplicate, onViewSolutions, activeLicenseStatus, isAdmin }: ScheduleListProps) {
  const recent = [...schedules].sort((a, b) => lastActivity(b) - lastActivity(a));
  return <div className="hd-plans">{recent.map((schedule, index) => {
    const name = schedule.institution?.name || 'Instituição sem nome';
    const logo = safeInstitutionLogo(schedule.institution?.logo);
    const licensed = Boolean(schedule.isLicensed || isAdmin);
    const pending = schedule.licenseStatus === 'Aguardando' || schedule.licenseStatus === 'under_review' ||
      (!schedule.licenseStatus && (activeLicenseStatus === 'Aguardando' || activeLicenseStatus === 'under_review'));
    const date = timestamp(schedule.createdAt);
    const meta = [
      schedule.institution?.year && `Ano letivo ${schedule.institution.year}`,
      schedule.institution?.shift && `Turno ${schedule.institution.shift}`,
    ].filter(Boolean).join(' · ');
    return <article className="hd-plan" key={schedule.id || `${name}-${index}`}>
      <div className="hd-plan-head">
        <div className="hd-school"><Icon name="school"/>{logo && <img alt="" src={logo} onError={e => {e.currentTarget.hidden = true;}}/>}</div>
        <div><h3><button type="button" onClick={() => onEdit(schedule)}>{name}</button></h3>{meta && <p>{meta}</p>}</div>
      </div>
      <div className="hd-plan-meta">
        <span className={`hd-badge ${schedule.status === 'Finalizado' ? 'hd-complete' : ''}`}>{schedule.status || 'Em andamento'}</span>
        <span><Icon name={licensed ? 'verified' : pending ? 'hourglass_top' : 'lock'}/>{licensed ? 'Acesso liberado' : pending ? 'Licença em análise' : 'Sem licença ativa'}</span>
        {date !== undefined && <span title={new Date(date).toLocaleString('pt-BR')}><Icon name="schedule"/>Criado em {new Date(date).toLocaleDateString('pt-BR')}</span>}
      </div>
      <div className="hd-plan-actions">
        <button type="button" onClick={() => onEdit(schedule)} aria-label={`Editar ${name}`}><Icon name="edit"/>Editar horário</button>
        <button type="button" onClick={() => onDuplicate(schedule)} aria-label={`Duplicar ${name}`}><Icon name="content_copy"/>Duplicar</button>
        <button type="button" disabled={!licensed} title={!licensed ? 'É necessária uma licença ativa para ver as soluções' : undefined} onClick={() => licensed && onViewSolutions(schedule)} aria-label={`${licensed ? 'Ver soluções de' : 'Soluções bloqueadas para'} ${name}`}><Icon name="calendar_view_week"/>Ver soluções</button>
        <button type="button" className="hd-delete" disabled={!schedule.id} onClick={() => schedule.id && onDelete(schedule.id)} aria-label={`Excluir ${name}`}><Icon name="delete"/>Excluir</button>
      </div>
    </article>;
  })}</div>;
}
