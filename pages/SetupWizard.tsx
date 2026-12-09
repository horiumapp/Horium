
import React, { useState, useMemo } from 'react';
import { SetupData, IntervalConfig, DaySchedule, TimeSlot } from '../types';
import { Step1Identification } from '../components/wizard/Step1_Identification';
import { Step2WeekConfig } from '../components/wizard/Step2_WeekConfig';
import { Step3Subjects } from '../components/wizard/Step3_Subjects';
import { Step4Classes } from '../components/wizard/Step4_Classes';
import { Step5Teachers } from '../components/wizard/Step5_Teachers';
import { Step6Options } from '../components/wizard/Step6_Options';
import { Step7Process } from '../components/wizard/Step7_Process';
import { Step8Result } from '../components/wizard/Step8_Result';
import { generateTimetable } from '../services/timetableGenerator';

import { scheduleService } from '../services/scheduleService';
import { audio } from '../services/audioService';
import '../components/wizard/guided-workspace.css';

interface SetupWizardProps {
  data: SetupData;
  setData: React.Dispatch<React.SetStateAction<SetupData>>;
  activeLicenseStatus?: string;
  isAdmin?: boolean;
  onLicenseNeeded?: () => void;
  onHoldAutosave?: () => void;
  onReleaseAutosave?: () => void;
  onPersistGenerated?: (snapshot: SetupData) => Promise<SetupData>;
  onSaveError?: (message: string | null) => void;
}

const SetupWizard: React.FC<SetupWizardProps> = ({ data, setData, activeLicenseStatus, isAdmin, onLicenseNeeded, onHoldAutosave, onReleaseAutosave, onPersistGenerated, onSaveError }) => {
  const [step, setStep] = useState(data.currentStep || 1);
  const [furthestStep, setFurthestStep] = useState(data.currentStep || 1);
  const [genProgress, setGenProgress] = useState(0);
  const [genMessage, setGenMessage] = useState('');
  const isProcessingRef = React.useRef(false);
  const generationAbortRef = React.useRef<AbortController | null>(null);
  const generationRunIdRef = React.useRef(0);
  const dataRef = React.useRef(data);
  dataRef.current = data;

  // Cancela geração em andamento ao desmontar o wizard
  React.useEffect(() => {
    return () => {
      generationAbortRef.current?.abort();
      generationAbortRef.current = null;
      generationRunIdRef.current += 1;
      onReleaseAutosave?.();
    };
  }, [onReleaseAutosave]);

  // Sync local step with prop data. Durante a geração o passo local fica à frente
  // de propósito, para o autosave não gravar um estado intermediário e invalidar a versão.
  React.useEffect(() => {
    if (isProcessingRef.current) return;
    if (data.currentStep && data.currentStep !== step) {
      setStep(data.currentStep);
      setFurthestStep(prev => Math.max(prev, data.currentStep || 1));
    }
  }, [data.currentStep]);

  // Persist step when changed locally
  const handleStepChange = (newStep: number) => {
    setStep(newStep);
    setFurthestStep(prev => Math.max(prev, newStep));
    setData(prev => ({ ...prev, currentStep: newStep }));
  };



  // Configurações da Semana (Lifted State from Step 2)
  const [activeDays, setActiveDays] = useState<string[]>(data.weekConfig?.activeDays || ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta']);
  const [startHour, setStartHour] = useState(data.weekConfig?.startHour ?? 7);
  const [startMinute, setStartMinute] = useState(data.weekConfig?.startMinute ?? 0);
  const [durationMinute, setDurationMinute] = useState(data.weekConfig?.durationMinute ?? 45);
  const [lessonsPerDayGlobal, setLessonsPerDayGlobal] = useState(data.weekConfig?.lessonsPerDayGlobal ?? 5);
  const [intervals, setIntervals] = useState<IntervalConfig[]>(data.weekConfig?.intervals || [
    { id: 'int-1', afterLesson: 2, durationMinutes: 15 }
  ]);

  // Update local states if data changes (e.g. after session restore)
  React.useEffect(() => {
    if (data.weekConfig) {
      if (JSON.stringify(data.weekConfig.activeDays) !== JSON.stringify(activeDays)) setActiveDays(data.weekConfig.activeDays);
      if (data.weekConfig.startHour !== startHour) setStartHour(data.weekConfig.startHour);
      if (data.weekConfig.startMinute !== startMinute) setStartMinute(data.weekConfig.startMinute);
      if (data.weekConfig.durationMinute !== durationMinute) setDurationMinute(data.weekConfig.durationMinute);
      if (data.weekConfig.lessonsPerDayGlobal !== lessonsPerDayGlobal) setLessonsPerDayGlobal(data.weekConfig.lessonsPerDayGlobal);
      if (JSON.stringify(data.weekConfig.intervals) !== JSON.stringify(intervals)) setIntervals(data.weekConfig.intervals);
    }
  }, [data.weekConfig]);

  // Optimized sync helper to avoid loops
  const updateWeekConfig = (newData: Partial<typeof data.weekConfig>) => {
    setData(prev => {
      const base = prev.weekConfig || {
        activeDays,
        startHour,
        startMinute,
        durationMinute,
        lessonsPerDayGlobal,
        intervals,
      };
      return {
        ...prev,
        weekConfig: {
          ...base,
          ...newData
        }
      };
    });
  };

  // Derived Grid Rows (Reused for Step 2 and Step 5)
  const gridRows = useMemo(() => {
    let currentTotalMinutes = startHour * 60 + startMinute;
    const rows: any[] = [];

    for (let i = 1; i <= lessonsPerDayGlobal; i++) {
      const startTime = currentTotalMinutes;
      const endTime = startTime + durationMinute;
      rows.push({ type: 'AULA', index: i, start: startTime, end: endTime });
      currentTotalMinutes = endTime;

      const afterThisLesson = intervals.filter(int => int.afterLesson === i);
      afterThisLesson.forEach(int => {
        rows.push({
          type: 'INTERVALO',
          id: int.id,
          duration: int.durationMinutes,
          start: currentTotalMinutes,
          end: currentTotalMinutes + int.durationMinutes
        });
        currentTotalMinutes += int.durationMinutes;
      });
    }
    return rows;
  }, [lessonsPerDayGlobal, startHour, startMinute, durationMinute, intervals]);

  const formatTime = (totalMinutes: number) => {
    const h = Math.floor(totalMinutes / 60) % 24;
    const m = totalMinutes % 60;
    return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}`;
  };

  const generateSchedule = (commit = true) => {
    const generatedSchedule: DaySchedule[] = activeDays.map(day => {
      const slots: TimeSlot[] = gridRows.map((row, idx) => ({
        id: crypto.randomUUID(),
        type: row.type,
        start: formatTime(row.start),
        end: formatTime(row.end)
      }));
      return { day, slots };
    });

    if (commit) setData(prev => ({ ...prev, schedule: generatedSchedule }));
    return generatedSchedule;
  };

  const handleBack = () => {
    handleStepChange(Math.max(1, step - 1));
  };

  const cancelGeneration = () => {
    generationAbortRef.current?.abort();
    generationAbortRef.current = null;
    generationRunIdRef.current += 1;
    isProcessingRef.current = false;
    setGenProgress(0);
    setGenMessage('');
    onReleaseAutosave?.();
    handleStepChange(6);
  };

  const handleRegenerateIntelligence = async () => {
    if (isProcessingRef.current) return;

    // Bloqueio de processamento se não possuir licença da grade ou acesso de admin
    const isEffectivelyLicensed = Boolean(data.isLicensed || isAdmin);
    if (!isEffectivelyLicensed) {
      onLicenseNeeded?.();
      return;
    }

    const runId = ++generationRunIdRef.current;
    const abortController = new AbortController();
    generationAbortRef.current?.abort();
    generationAbortRef.current = abortController;

    try {
      isProcessingRef.current = true;
      onHoldAutosave?.();
      setStep(7);
      setFurthestStep(prev => Math.max(prev, 7));
      setGenProgress(2);
      setGenMessage('Iniciando motor de busca profunda...');

      const schedule = generateSchedule(false);
      const source = dataRef.current;
      // Só fixações são obrigatórias; a grade exibida é uma sugestão móvel na etapa Resultado.
      const manualFixed = (source.pinnedLessons && source.pinnedLessons.length > 0)
        ? source.pinnedLessons
        : (source.fixedLessons || []).filter(fl => fl.isManual);

      const resultData = {
        ...source,
        schedule,
        fixedLessons: manualFixed,
        status: 'Processando'
      };

      const result = await generateTimetable(resultData, (p, m) => {
        if (runId !== generationRunIdRef.current) return;
        setGenProgress(p);
        setGenMessage(m);
      }, { signal: abortController.signal, previousLessons: step === 8 ? source.fixedLessons : undefined });

      if (runId !== generationRunIdRef.current || abortController.signal.aborted) return;

      const finalData: SetupData = {
        ...dataRef.current,
        schedule,
        fixedLessons: result.fixedLessons,
        failures: result.failures,
        status: 'Finalizado',
        currentStep: 8,
      };

      // Não persiste resultado de uma geração já cancelada/superseded
      if (runId !== generationRunIdRef.current || abortController.signal.aborted) return;

      let persisted = finalData;
      try {
        persisted = onPersistGenerated
          ? await onPersistGenerated(finalData)
          : await scheduleService.saveSchedule(finalData);
        onSaveError?.(null);
      } catch (saveErr) {
        console.error('Grade gerada, mas o salvamento falhou:', saveErr);
        onSaveError?.('A grade foi gerada, mas não foi possível salvá-la agora. Ela continua nesta sessão.');
      }

      if (runId !== generationRunIdRef.current || abortController.signal.aborted) return;

      setData(persisted);
      setStep(8);
      setFurthestStep(prev => Math.max(prev, 8));
      audio.playSuccess();
    } catch (err: any) {
      if (err?.name === 'AbortError' || runId !== generationRunIdRef.current) return;
      console.error('Erro na geração de horários:', err);
      alert('Ocorreu um erro ao gerar os horários. Tente novamente.');
      setStep(6);
      // Reagenda o autosave das edições que ficaram só em memória.
      setData(prev => ({ ...prev, currentStep: 6 }));
    } finally {
      if (runId === generationRunIdRef.current) {
        isProcessingRef.current = false;
        generationAbortRef.current = null;
        onReleaseAutosave?.();
      }
    }
  };

  // Se o usuário carregar ou navegar diretamente para o Step 7, inicia a geração automaticamente
  React.useEffect(() => {
    if (step === 7 && !isProcessingRef.current) {
      handleRegenerateIntelligence();
    }
  }, [step]);

  const renderCurrentStep = () => {
    switch (step) {
      case 1:
        return (
          <Step1Identification
            data={data}
            setData={setData}
            onNext={() => handleStepChange(2)}
          />
        );
      case 2:
        return (
          <Step2WeekConfig
            startHour={startHour} setStartHour={(val) => { setStartHour(val); updateWeekConfig({ startHour: val }); }}
            startMinute={startMinute} setStartMinute={(val) => { setStartMinute(val); updateWeekConfig({ startMinute: val }); }}
            durationMinute={durationMinute} setDurationMinute={(val) => { setDurationMinute(val); updateWeekConfig({ durationMinute: val }); }}
            lessonsPerDayGlobal={lessonsPerDayGlobal} setLessonsPerDayGlobal={(val) => { setLessonsPerDayGlobal(val); updateWeekConfig({ lessonsPerDayGlobal: val }); }}
            intervals={intervals} setIntervals={(val) => { setIntervals(val); updateWeekConfig({ intervals: val }); }}
            activeDays={activeDays} setActiveDays={(val) => { setActiveDays(val); updateWeekConfig({ activeDays: val }); }}
            data={data}
            onNext={() => {
              generateSchedule();
              handleStepChange(3);
            }}
            onBack={handleBack}
          />
        );
      case 3:
        return (
          <Step3Subjects
            data={data}
            setData={setData}
            onNext={() => handleStepChange(4)}
            onBack={handleBack}
          />
        );
      case 4:
        return (
          <Step4Classes
            data={data}
            setData={setData}
            activeDays={activeDays}
            gridRows={gridRows}
            onNext={() => handleStepChange(5)}
            onBack={handleBack}
          />
        );
      case 5:
        return (
          <Step5Teachers
            data={data}
            setData={setData}
            activeDays={activeDays}
            gridRows={gridRows}
            onComplete={() => handleStepChange(6)}
            onBack={handleBack}
          />
        );
      case 6:
        return (
          <Step6Options
            data={data}
            setData={setData}
            gridRows={gridRows}
            onNext={handleRegenerateIntelligence}
            onBack={handleBack}
          />
        );
      case 7:
        return (
          <Step7Process
            progress={genProgress}
            message={genMessage}
            onBack={cancelGeneration}
          />
        );
      case 8:
        return (
          <Step8Result
            data={data}
            setData={setData}
            onReprocess={handleRegenerateIntelligence}
            activeLicenseStatus={activeLicenseStatus}
            isAdmin={isAdmin}
            onLicenseNeeded={onLicenseNeeded}
          />
        );
      default:
        return null;
    }
  };

  const steps = [
    { n: 1, title: 'Identificação', icon: 'school' },
    { n: 2, title: 'Semana', icon: 'calendar_month' },
    { n: 3, title: 'Disciplinas', icon: 'menu_book' },
    { n: 4, title: 'Turmas', icon: 'groups' },
    { n: 5, title: 'Professores', icon: 'person' },
    { n: 6, title: 'Opções', icon: 'settings' },
    { n: 7, title: 'Processar', icon: 'bolt' },
    { n: 8, title: 'Resultado', icon: 'calendar_view_week' }
  ];

  return (
    <div className={`gw-workspace ${step === 8 ? 'gw-wide' : ''}`}>
      <div className="gw-top no-print">
        <div><p className="gw-kicker">Planejamento escolar</p><h1>Configuração da grade</h1></div>
        {data.id && <div className="gw-save" role="status">
          <span className="material-symbols-outlined" aria-hidden="true">cloud_sync</span>
          <div>Salvamento automático
            {data.updatedAt && !Number.isNaN(Date.parse(data.updatedAt)) && <small>Última sincronização: {new Date(data.updatedAt).toLocaleTimeString('pt-BR', {hour:'2-digit', minute:'2-digit'})}</small>}
          </div>
        </div>}
      </div>
      <div className="gw-layout">
      <nav className="gw-guide no-print" aria-label="Etapas da configuração">
        <div className="gw-guide-title"><span>Roteiro da grade</span><strong>{String(step).padStart(2, '0')} / 08</strong></div>
        <div className="gw-meter"><i style={{width: `${step * 12.5}%`}} /></div>
        <ol>{steps.map((s) => (
          <li key={s.n}>
          <button
            onClick={() => {
              if (s.n <= furthestStep) {
                if (isProcessingRef.current && s.n !== 7) {
                  generationAbortRef.current?.abort();
                  generationAbortRef.current = null;
                  generationRunIdRef.current += 1;
                  isProcessingRef.current = false;
                  setGenProgress(0);
                  setGenMessage('');
                  onReleaseAutosave?.();
                }
                handleStepChange(s.n);
              }
            }}
            disabled={s.n > furthestStep}
            aria-current={step === s.n ? 'step' : undefined}
            aria-label={`Etapa ${s.n}: ${s.title}${step === s.n ? ', atual' : ''}`}
            className={`gw-step ${s.n === step ? 'is-current' : s.n < step ? 'is-complete' : ''}`}
          >
            <span className="gw-number">{s.n < step ? <span className="material-symbols-outlined" aria-hidden="true">check</span> : String(s.n).padStart(2, '0')}</span>
            <span>{s.title}</span>
          </button></li>
        ))}</ol>
      </nav>
      <div className="gw-panel">
        {renderCurrentStep()}
      </div>
      </div>
    </div>
  );
};

export default SetupWizard;
