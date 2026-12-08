import React from 'react';
import './guided-workspace.css';

interface Props {
  progress: number;
  message?: string;
  onCancel?: () => void;
  onComplete?: () => void;
}

const stages = [
  {label:'Verificar disponibilidade', end:30},
  {label:'Distribuir aulas e professores', end:60},
  {label:'Otimizar a grade', end:100},
];

export function GenerationProgress({progress, message, onCancel, onComplete}: Props) {
  const value = Math.min(100, Math.max(0, Math.round(progress)));
  const activeStage = stages.findIndex(stage => value < stage.end);
  return <section className="gw-process" aria-label="Geração do horário">
    <div className="gw-process-card">
      <div className="gw-process-mark"><span className="material-symbols-outlined" aria-hidden="true">{value === 100 ? 'task_alt' : 'calendar_month'}</span></div>
      <p className="gw-kicker">Motor de horários</p>
      <h1>{value === 100 ? 'Grade processada' : 'Gerando sua grade'}</h1>
      <p className="gw-process-intro">O horário combina a carga das turmas, a disponibilidade dos professores e as regras da instituição.</p>
      <div className="gw-proc-meta"><span>Progresso da geração</span><strong>{value}%</strong></div>
      <div className="gw-meter" role="progressbar" aria-label="Geração da grade" aria-valuenow={value} aria-valuemin={0} aria-valuemax={100}><i style={{width:`${value}%`}} /></div>
      <p className="gw-proc-message" role="status">{message || (activeStage < 0 ? 'Processamento concluído.' : stages[activeStage].label)}</p>
      <ol className="gw-stages">{stages.map((stage, index) => <li key={stage.label} data-active={index === activeStage} aria-current={index === activeStage ? 'step' : undefined}>
        <span className="material-symbols-outlined" aria-hidden="true">{value >= stage.end ? 'check_circle' : index === activeStage ? 'radio_button_checked' : 'radio_button_unchecked'}</span>
        {stage.label}
      </li>)}</ol>
      <div className="gw-proc-actions">
        <span>{value === 100 ? 'Geração concluída.' : 'Mantenha esta página aberta.'}</span>
        {onCancel && <button type="button" onClick={onCancel}>Cancelar geração e voltar</button>}
        {value === 100 && onComplete && <button type="button" className="gw-proc-next" onClick={onComplete}>Visualizar resultado</button>}
      </div>
    </div>
  </section>;
}
