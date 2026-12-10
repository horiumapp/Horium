import React, { useState, Suspense, lazy, useEffect } from 'react';
import { AppView, SetupData } from './types';
import { INITIAL_SETUP } from './constants';
import Layout from './components/Layout';
import { scheduleService } from './services/scheduleService';
import { generateTimetable } from './services/timetableGenerator';
import { isGeneratorAbortError } from './services/generatorAbort';
import { authService } from './services/authService';
import { supabase } from './services/supabaseClient';
import { audio } from './services/audioService';
import { adminLicenseService } from './services/adminLicenseService';
import { businessToday, isBusinessDateExpired } from './utils/businessDate';

const LoginPage = lazy(() => import('./pages/LoginPage'));
const ResetPasswordForm = lazy(() => import('./components/auth/ResetPasswordForm'));
const DashboardPage = lazy(() => import('./pages/DashboardPage'));
const SetupWizard = lazy(() => import('./pages/SetupWizard'));
const ProcessingPage = lazy(() => import('./pages/ProcessingPage'));
const TimetableResult = lazy(() => import('./pages/TimetableResultNew'));
const PlansPage = lazy(() => import('./pages/PlansPage'));
const LicensesPage = lazy(() => import('./pages/LicensesPage'));
const TestModeStartPage = lazy(() => import('./pages/TestModeStartPage'));
const AdminPanelPage = lazy(() => import('./pages/AdminPanelPage'));

const PageLoader = () => (
  <div className="horium-loading" role="status" aria-busy="true">
    <span className="sr-only">Carregando Horium…</span>
    <div aria-hidden="true"><i/><i/><i/></div>
  </div>
);

const App: React.FC = () => {
  const [currentView, setView] = useState<AppView>(AppView.LOGIN);
  const [setupData, setSetupData] = useState<SetupData>(INITIAL_SETUP);
  const [schedules, setSchedules] = useState<SetupData[]>([]);
  const [activeLicenseStatus, setActiveLicenseStatus] = useState<string>('Sem Licença');
  const [isAdmin, setIsAdmin] = useState(false);
  const [session, setSession] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isMuted, setIsMuted] = useState(() => {
    const saved = localStorage.getItem('horium_muted');
    return saved === 'true';
  });
  const [generationProgress, setGenerationProgress] = useState(0);
  const [generationMessage, setGenerationMessage] = useState('');
  const [showResetPasswordModal, setShowResetPasswordModal] = useState(false);

  const handleSetMuted = (muted: boolean) => {
    setIsMuted(muted);
    audio.setMuted(muted);
  };

  // Sync initial state with audio service
  useEffect(() => {
    audio.setMuted(isMuted);
  }, []);

  const latestSaveSeq = React.useRef(0);
  const setupDataRef = React.useRef(setupData);
  const saveChainRef = React.useRef(Promise.resolve());
  const lastSavedJson = React.useRef('');
  const generationActiveRef = React.useRef(false);
  // A versão confirmada pelo servidor pode chegar antes do re-render.
  // Não deixar um estado mais antigo apagar esse número, senão o próximo
  // save dispara CONFLICT contra o próprio salvamento automático.
  {
    const rendered = setupData;
    const held = setupDataRef.current;
    if (
      held?.id &&
      held.id === rendered.id &&
      typeof held.version === 'number' &&
      (rendered.version ?? 0) < held.version
    ) {
      setupDataRef.current = { ...rendered, version: held.version, updatedAt: held.updatedAt ?? rendered.updatedAt };
    } else {
      setupDataRef.current = rendered;
    }
  }

  /** Conteúdo relevante para dirty-check (ignora metadados de OCC/persistência). */
  const stableSetupJson = (data: SetupData) => {
    const { version: _v, updatedAt: _u, createdAt: _c, ...rest } = data;
    return JSON.stringify(rest);
  };

  const markSetupAsSaved = (data: SetupData) => {
    lastSavedJson.current = stableSetupJson(data);
  };

  const syncLocalScheduleVersion = (id: string, version?: number, updatedAt?: string) => {
    if (typeof version !== 'number') return;
    if (setupDataRef.current.id === id && (setupDataRef.current.version ?? 0) <= version) {
      setupDataRef.current = { ...setupDataRef.current, version, updatedAt };
    }
    setSetupData(prev => {
      if (prev.id !== id) return prev;
      if (prev.version === version && prev.updatedAt === updatedAt) return prev;
      const next = { ...prev, version, updatedAt };
      if ((setupDataRef.current.version ?? 0) <= version) {
        setupDataRef.current = next;
      }
      return next;
    });
  };

  // Debounced Auto-save com proteção contra race conditions e backup local
  useEffect(() => {
    if (!setupData.id || loading || currentView === AppView.PROCESSING || currentView === AppView.LOGIN || !session) return;
    if (generationActiveRef.current) return;

    const pendingJson = stableSetupJson(setupData);
    if (pendingJson === lastSavedJson.current) return;

    // Backup local imediato para não perder dados digitados mesmo com erro no banco
    // Defesa de paywall: grades sem licença aprovada não persistem a solução (fixedLessons) no navegador
    try {
      const isActuallyLicensed = Boolean(setupData.isLicensed || isAdmin);
      const draftToSave = {
        ...(isActuallyLicensed ? setupData : { ...setupData, fixedLessons: [] }),
        _draftSavedAt: new Date().toISOString(),
      };
      localStorage.setItem(`horium_draft_${setupData.id}`, JSON.stringify(draftToSave));
    } catch (e) {
      console.warn('Erro ao salvar rascunho local:', e);
      try {
        localStorage.removeItem(`horium_draft_${setupData.id}`);
      } catch {
        // O rascunho antigo não pode sobrescrever a logo gravada no banco.
      }
    }

    const currentSeq = ++latestSaveSeq.current;
    const timer = setTimeout(() => {
      saveChainRef.current = saveChainRef.current
        .catch(() => undefined)
        .then(async () => {
          if (currentSeq !== latestSaveSeq.current) return;
          try {
            setIsSaving(true);
            setSaveError(null);
            let saved = null as Awaited<ReturnType<typeof scheduleService.saveSchedule>> | null;
            let lastErr: unknown = null;
            for (let attempt = 0; attempt < 3; attempt++) {
              // Sempre ler o ref no momento do save: a versão pode ter sido
              // sincronizada por um save anterior ainda na cadeia.
              const snapshot = setupDataRef.current;
              try {
                saved = await scheduleService.saveSchedule(snapshot);
                lastErr = null;
                break;
              } catch (err) {
                lastErr = err;
                const msg = err instanceof Error ? err.message : '';
                if (msg.startsWith('CONFLICT:')) break;
                if (attempt < 2) await new Promise(r => setTimeout(r, 400 * (attempt + 1)));
              }
            }
            if (lastErr) throw lastErr;
            if (!saved) return;

            // Sempre sincroniza a versão local — mesmo se já houver um save mais novo
            // na fila — para o próximo OCC não usar versão stale.
            syncLocalScheduleVersion(saved.id!, saved.version, saved.updatedAt);
            setSchedules(prev => prev.map(s => s.id === saved!.id ? {
              ...s,
              ...saved!,
              version: saved!.version,
              updatedAt: saved!.updatedAt,
              institution: {
                ...saved!.institution,
                logo: saved!.institution?.logo ?? setupDataRef.current.institution?.logo ?? null
              }
            } : s));

            if (currentSeq === latestSaveSeq.current) {
              lastSavedJson.current = stableSetupJson(setupDataRef.current);
              try { localStorage.removeItem(`horium_draft_${saved.id}`); } catch { /* ignore */ }
              console.log('Auto-save successful');
            }
          } catch (err: unknown) {
            if (currentSeq === latestSaveSeq.current) {
              console.error('Auto-save failed:', err);
              if (session && currentView !== AppView.LOGIN) {
                const msg = err instanceof Error ? err.message : '';
                setSaveError(
                  msg.startsWith('CONFLICT:')
                    ? 'A grade foi alterada em outra aba. Recarregue para não sobrescrever dados mais recentes.'
                    : msg.includes('audit_logs')
                    ? 'Erro no Supabase (tabela audit_logs ausente). Seus dados estão preservados localmente.'
                    : 'Erro ao salvar automaticamente. Verifique sua conexão.'
                );
              }
            }
          } finally {
            if (currentSeq === latestSaveSeq.current) {
              setIsSaving(false);
            }
          }
        });
    }, 1500);

    return () => clearTimeout(timer);
  }, [setupData, loading, currentView, session]);

  const clearLocalDrafts = () => {
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.startsWith('horium_draft_')) {
          keysToRemove.push(key);
        }
      }
      keysToRemove.forEach(key => localStorage.removeItem(key));
    } catch (e) {
      console.warn('Erro ao limpar rascunhos locais:', e);
    }
  };

  const loadLicenseStatus = async (userId?: string) => {
    if (!userId) {
      setIsAdmin(false);
      setActiveLicenseStatus('Sem Licença');
      return;
    }
    try {
      const adminFlag = await adminLicenseService.isCurrentUserAdmin().catch(() => false);
      setIsAdmin(adminFlag);
      if (adminFlag) {
        setActiveLicenseStatus('Aprovado');
        return;
      }

      const { data: userLicenses, error: licenseError } = await supabase
        .from('licenses')
        .select('payment_status, valid_until')
        .eq('user_id', userId)
        .order('created_at', { ascending: false });

      if (!licenseError && userLicenses && userLicenses.length > 0) {
        const todayStr = businessToday();
        const activeApproved = userLicenses.filter(l => {
          if (l.payment_status !== 'Aprovado') return false;
          return !isBusinessDateExpired(l.valid_until, todayStr);
        });

        const hasPending = userLicenses.some(l => l.payment_status === 'Aguardando' || l.payment_status === 'under_review');
        const hasExpired = userLicenses.some(l => l.payment_status === 'Aprovado' && isBusinessDateExpired(l.valid_until, todayStr));

        if (activeApproved.length > 0) {
          setActiveLicenseStatus('Aprovado');
        } else if (hasPending) {
          setActiveLicenseStatus('Aguardando');
        } else if (hasExpired) {
          setActiveLicenseStatus('Expirada');
        } else {
          setActiveLicenseStatus(userLicenses[0].payment_status || 'Sem Licença');
        }
      } else {
        setActiveLicenseStatus('Sem Licença');
      }
    } catch {
      setIsAdmin(false);
      setActiveLicenseStatus('Sem Licença');
    }
  };

  useEffect(() => {
    // Initial session check
    const checkSession = async () => {
      try {
        const currentSession = await authService.getSession();
        setSession(currentSession);
        if (currentSession) {
          const savedView = localStorage.getItem('horium_last_view') as AppView;
          const savedScheduleId = localStorage.getItem('horium_last_schedule_id');

          const fetchedSchedules = await scheduleService.getSchedules();
          setSchedules(fetchedSchedules);

          await loadLicenseStatus(currentSession.user.id);

          if (savedView && Object.values(AppView).includes(savedView) && savedView !== AppView.LOGIN) {
            const restoredView = savedView === AppView.PROCESSING ? AppView.SETUP : savedView;
            if (savedScheduleId) {
              const lastSchedule = fetchedSchedules.find(s => s.id === savedScheduleId);
              let draftData = null;
              try {
                const localDraft = localStorage.getItem(`horium_draft_${savedScheduleId}`);
                if (localDraft) draftData = JSON.parse(localDraft);
              } catch (e) {
                console.warn('Erro ao recuperar rascunho local:', e);
              }

              let finalSchedule = lastSchedule || draftData;
              if (draftData && lastSchedule) {
                const draftTs = Date.parse(draftData._draftSavedAt || draftData.updatedAt || '') || 0;
                const serverTs = Date.parse(lastSchedule.updatedAt || lastSchedule.createdAt || '') || 0;
                const draftIsFresher = draftTs > serverTs;
                if (draftIsFresher) {
                  const draftHasLogo = Object.prototype.hasOwnProperty.call(draftData.institution || {}, 'logo');
                  finalSchedule = {
                    ...draftData,
                    version: lastSchedule.version,
                    updatedAt: lastSchedule.updatedAt,
                    institution: {
                      ...lastSchedule.institution,
                      ...draftData.institution,
                      logo: draftHasLogo ? draftData.institution.logo : lastSchedule.institution?.logo
                    }
                  };
                } else {
                  finalSchedule = lastSchedule;
                }
              }
                if (finalSchedule) {
                // Se o servidor indicar que a grade NÃO é licenciada e o usuário não é admin, impede que um rascunho local
                // reidrate fixedLessons ou force isLicensed como true
                const adminFlag = await adminLicenseService.isCurrentUserAdmin().catch(() => false);
                setIsAdmin(adminFlag);
                const isServerLicensed = !!lastSchedule?.isLicensed || adminFlag;
                if (!isServerLicensed) {
                  finalSchedule = {
                    ...finalSchedule,
                    isLicensed: false,
                    licenseStatus: lastSchedule?.licenseStatus || 'Sem Licença',
                    fixedLessons: []
                  };
                } else if (finalSchedule.id && (!finalSchedule.fixedLessons || finalSchedule.fixedLessons.length === 0)) {
                  const solution = await scheduleService.getScheduleSolution(finalSchedule.id);
                  if (solution.length > 0) {
                    finalSchedule = { ...finalSchedule, fixedLessons: solution };
                  }
                }
                // Só marca limpo se não estamos reidratando um rascunho local mais novo.
                const restoringDraft = !!(draftData && lastSchedule && (Date.parse(draftData._draftSavedAt || draftData.updatedAt || '') || 0) > (Date.parse(lastSchedule.updatedAt || lastSchedule.createdAt || '') || 0));
                if (!restoringDraft) markSetupAsSaved(finalSchedule);
                setSetupData(finalSchedule);
                setView(restoredView);
              } else {
                setView(AppView.DASHBOARD);
              }
            } else {
              setView(savedView === AppView.PROCESSING ? AppView.DASHBOARD : savedView);
            }
          } else {
            setView(AppView.DASHBOARD);
          }
        } else {
          setView(AppView.LOGIN);
          setSetupData(INITIAL_SETUP);
          setSaveError(null);
          setIsSaving(false);
        }
      } catch (err) {
        console.error('Error during session check:', err);
        setView(AppView.LOGIN);
      } finally {
        setLoading(false);
      }
    };

    // Detect password recovery directly from URL hash or path
    if (
      window.location.hash.includes('type=recovery') ||
      window.location.search.includes('type=recovery') ||
      window.location.pathname.includes('reset-password')
    ) {
      setShowResetPasswordModal(true);
    }

    checkSession();

    // Listen for auth changes
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, newSession) => {
      setSession(newSession);
      if (event === 'PASSWORD_RECOVERY') {
        setShowResetPasswordModal(true);
      }
      // O refresh do token e o evento inicial não exigem nova descarga aqui (checkSession já carrega no mount).
      if (event === 'TOKEN_REFRESHED' || event === 'INITIAL_SESSION') return;
      if (newSession) {
        loadLicenseStatus(newSession.user.id);
        scheduleService.getSchedules()
          .then(setSchedules)
          .catch(err => console.error('Error loading schedules:', err));
      } else {
        setView(AppView.LOGIN);
        setSchedules([]);
        setSetupData(INITIAL_SETUP);
        setSaveError(null);
        setIsSaving(false);
        setIsAdmin(false);
        setActiveLicenseStatus('Sem Licença');
        localStorage.removeItem('horium_last_view');
        localStorage.removeItem('horium_last_schedule_id');
        clearLocalDrafts();
      }
    });

    return () => {
      subscription.unsubscribe();
    };
  }, []);

  // Refresh data when returning to Dashboard from other views
  const prevViewRef = React.useRef<AppView>(currentView);
  useEffect(() => {
    if (currentView === AppView.DASHBOARD && prevViewRef.current !== AppView.LOGIN && prevViewRef.current !== AppView.DASHBOARD && session) {
      scheduleService.getSchedules().then(setSchedules).catch(console.error);
      loadLicenseStatus(session.user?.id);
    }
    prevViewRef.current = currentView;
  }, [currentView, session]);

  const handleLogin = () => {
    audio.playClick();
    setView(AppView.DASHBOARD);
  };

  const handleLogout = async () => {
    try {
      generationAbortRef.current?.abort();
      generationAbortRef.current = null;
      generationRunIdRef.current += 1;
      await authService.signOut();
      setSession(null);
      setSetupData(INITIAL_SETUP);
      setSaveError(null);
      setIsSaving(false);
      setIsAdmin(false);
      setActiveLicenseStatus('Sem Licença');
      localStorage.removeItem('horium_last_view');
      localStorage.removeItem('horium_last_schedule_id');
      clearLocalDrafts();
      setView(AppView.LOGIN);
    } catch (err) {
      console.error('Logout error:', err);
    }
  };

  const holdAutosaveForGeneration = React.useCallback(() => {
    generationActiveRef.current = true;
    // Invalida o debounce já agendado. O snapshot final da geração é quem persiste.
    latestSaveSeq.current += 1;
  }, []);

  const releaseAutosaveAfterGeneration = React.useCallback(() => {
    generationActiveRef.current = false;
  }, []);

  const persistGeneratedSchedule = React.useCallback(async (snapshot: SetupData): Promise<SetupData> => {
    generationActiveRef.current = false;
    await saveChainRef.current.catch(() => undefined);

    const saveOnce = () => {
      const version = setupDataRef.current.id === snapshot.id
        ? setupDataRef.current.version
        : snapshot.version;
      return scheduleService.saveSchedule({ ...snapshot, version });
    };

    let saved: SetupData;
    try {
      saved = await saveOnce();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (!msg.startsWith('CONFLICT:')) throw err;
      await saveChainRef.current.catch(() => undefined);
      const version = setupDataRef.current.id === snapshot.id
        ? setupDataRef.current.version
        : snapshot.version;
      saved = await scheduleService.saveSchedule({ ...snapshot, version });
    }

    const next = {
      ...snapshot,
      id: saved.id,
      version: saved.version,
      updatedAt: saved.updatedAt,
    };
    setupDataRef.current = next;
    lastSavedJson.current = stableSetupJson(next);
    return next;
  }, []);

  const handleNewSchedule = async () => {
    try {
      const newSchedule = { ...INITIAL_SETUP, createdAt: new Date().toISOString() };
      const saved = await scheduleService.saveSchedule(newSchedule);
      const next = isAdmin ? { ...saved, isLicensed: true, licenseStatus: 'Aprovado' } : saved;
      if (next.id) localStorage.setItem('horium_last_schedule_id', next.id);
      setSchedules(prev => [next, ...prev]);
      markSetupAsSaved(next);
      setSetupData(next);
      setView(AppView.SETUP);
    } catch (err) {
      console.error('Error creating schedule:', err);
      alert('Erro ao criar novo horário. Tente novamente.');
    }
  };

  const handleOpenLicenses = () => {
    audio.playClick();
    setView(AppView.LICENSES);
  };

  const generationAbortRef = React.useRef<AbortController | null>(null);
  const generationRunIdRef = React.useRef(0);

  React.useEffect(() => {
    return () => {
      generationAbortRef.current?.abort();
      generationAbortRef.current = null;
      generationRunIdRef.current += 1;
    };
  }, []);

  const cancelGeneration = () => {
    generationAbortRef.current?.abort();
    generationAbortRef.current = null;
    generationRunIdRef.current += 1;
    setGenerationProgress(0);
    setGenerationMessage('');
    setView(AppView.SETUP);
  };

  const handleSetupComplete = async () => {
    audio.playClick();
    if (!Boolean(setupData.isLicensed || isAdmin)) {
      setView(AppView.PLANS);
      return;
    }
    setView(AppView.PROCESSING);
    setGenerationProgress(0);
    setGenerationMessage('Iniciando motor de IA...');

    const runId = ++generationRunIdRef.current;
    const abortController = new AbortController();
    generationAbortRef.current?.abort();
    generationAbortRef.current = abortController;

    try {
      const manualFixed = (setupData.pinnedLessons && setupData.pinnedLessons.length > 0)
        ? setupData.pinnedLessons
        : (setupData.fixedLessons || []).filter(fl => fl.isManual);

      const dataToGenerate = {
        ...setupData,
        fixedLessons: manualFixed,
        status: 'Processando'
      };

      const result = await generateTimetable(dataToGenerate, (progress, message) => {
        if (runId !== generationRunIdRef.current || abortController.signal.aborted) return;
        setGenerationProgress(progress);
        setGenerationMessage(message);
      }, { signal: abortController.signal, previousLessons: currentView === AppView.RESULT ? setupData.fixedLessons : undefined });

      if (abortController.signal.aborted || runId !== generationRunIdRef.current) return;

      // We only update the data here. The actual transition to the RESULT view
      // and the "playSuccess" audio will happen when the user clicks the 
      // "Visualizar Resultado" button in the ProcessingPage 
      // (which calls handleProcessingComplete).
      setSetupData(prev => ({
        ...prev,
        fixedLessons: result.fixedLessons,
        failures: result.failures
      }));
    } catch (err: unknown) {
      if (isGeneratorAbortError(err)) return;
      console.error('Erro na geração de horários:', err);
      alert('Ocorreu um erro ao gerar os horários. Tente novamente.');
      setView(AppView.SETUP);
    } finally {
      if (generationAbortRef.current === abortController) {
        generationAbortRef.current = null;
      }
    }
  };

  const handleProcessingComplete = async () => {
    // Play the success sound IMMEDIATELY on click to preserve the user-gesture context.
    // If we wait for the saveSchedule Promise, the browser might block the AudioContext.
    audio.playSuccess();
    try {
      setIsSaving(true);
      setSaveError(null);
      latestSaveSeq.current += 1; // invalida autosave em voo com snapshot antigo
      await saveChainRef.current.catch(() => undefined);
      const currentVersion = setupDataRef.current.id === setupData.id
        ? setupDataRef.current.version
        : setupData.version;
      const finalData = { ...setupData, version: currentVersion, status: 'Finalizado' };
      const saved = await scheduleService.saveSchedule(finalData);
      setSchedules(prev => prev.map(s => s.id === saved.id ? saved : s));
      markSetupAsSaved(saved);
      setSetupData(saved);

      const isLicensed = Boolean(saved.isLicensed || isAdmin);
      if (!isLicensed) {
        alert('Grade otimizada com sucesso!\n\nPara visualizar as tabelas e exportar os resultados dos professores, você precisa ter uma licença ativa para esta grade. Você será redirecionado para os planos.');
        setView(AppView.PLANS);
      } else {
        setView(AppView.RESULT);
      }
    } catch (err) {
      console.error('Error finalizing schedule:', err);
      setSaveError('Erro ao finalizar o horário. Tente novamente.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleStartTestModeLanding = () => {
    setView(AppView.TEST_MODE_START);
  };

  const handleActualStartTest = async () => {
    try {
      const newSchedule = { ...INITIAL_SETUP, createdAt: new Date().toISOString() };
      const saved = await scheduleService.saveSchedule(newSchedule);
      const next = isAdmin ? { ...saved, isLicensed: true, licenseStatus: 'Aprovado' } : saved;
      if (next.id) localStorage.setItem('horium_last_schedule_id', next.id);
      setSchedules(prev => [next, ...prev]);
      markSetupAsSaved(next);
      setSetupData(next);
      setView(AppView.SETUP);
    } catch (err) {
      console.error('Error starting test mode:', err);
    }
  };

  const handleEditSchedule = async (schedule: SetupData) => {
    let next = schedule;
    const licensed = Boolean(schedule.isLicensed || isAdmin);
    if (licensed && schedule.id && (!schedule.fixedLessons || schedule.fixedLessons.length === 0)) {
      const solution = await scheduleService.getScheduleSolution(schedule.id);
      if (solution.length > 0) {
        next = { ...schedule, fixedLessons: solution };
      }
    }
    if (next.id) localStorage.setItem('horium_last_schedule_id', next.id);
    markSetupAsSaved(next);
    setSetupData(next);
    setView(AppView.SETUP);
  };

  const handleDeleteSchedule = async (id: string) => {
    if (confirm('Tem certeza que deseja excluir este horário?')) {
      try {
        await scheduleService.deleteSchedule(id);
        setSchedules(prev => prev.filter(s => s.id !== id));
        try { localStorage.removeItem(`horium_draft_${id}`); } catch { /* ignore */ }
        if (setupData.id === id) {
          localStorage.removeItem('horium_last_schedule_id');
          setSetupData(INITIAL_SETUP);
          lastSavedJson.current = '';
        }
      } catch (err) {
        console.error('Error deleting schedule:', err);
        alert('Erro ao excluir horário.');
      }
    }
  };

  const handleDuplicateSchedule = async (schedule: SetupData) => {
    try {
      setIsSaving(true);
      // Create a deep copy and prepare for new insert
      const { id: _id, createdAt: _c, updatedAt: _u, version: _v, ...rest } = schedule;

      const duplicatedData: SetupData = {
        ...rest,
        institution: {
          ...rest.institution,
          name: `${rest.institution.name} (Cópia)`
        },
        createdAt: new Date().toISOString(),
        status: 'Em andamento',
        fixedLessons: [],
        pinnedLessons: [],
        failures: [],
        isLicensed: false,
        licenseStatus: 'Sem Licença'
      };

      const saved = await scheduleService.saveSchedule(duplicatedData);
      setSchedules(prev => [saved, ...prev]);
      audio.playClick();
    } catch (err) {
      console.error('Error duplicating schedule:', err);
      alert('Erro ao duplicar horário.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleViewSolutions = async (schedule: SetupData) => {
    const isLicensed = Boolean(schedule.isLicensed || isAdmin);
    let next = schedule;
    if (isLicensed && schedule.id && (!schedule.fixedLessons || schedule.fixedLessons.length === 0)) {
      const solution = await scheduleService.getScheduleSolution(schedule.id);
      if (solution.length > 0) {
        next = { ...schedule, fixedLessons: solution };
      }
    }
    if (next.id) localStorage.setItem('horium_last_schedule_id', next.id);
    markSetupAsSaved(next);
    setSetupData(next);
    if (!isLicensed) {
      alert('Para visualizar as tabelas e exportar esta grade de horários, é necessário possuir uma licença ativa. Você será redirecionado para a página de planos.');
      setView(AppView.PLANS);
      return;
    }
    setView(AppView.RESULT);
    audio.playClick();
  };

  const handleUpdateData = React.useCallback((newData: SetupData | ((prev: SetupData) => SetupData)) => {
    setSetupData(prev => {
      const updated = typeof newData === 'function' ? newData(prev) : newData;
      if (updated.id) {
        localStorage.setItem('horium_last_schedule_id', updated.id);
      }
      return updated;
    });
  }, []);

  useEffect(() => {
    if (currentView !== AppView.LOGIN && currentView !== AppView.PROCESSING) {
      localStorage.setItem('horium_last_view', currentView);
    }
  }, [currentView]);

  useEffect(() => {
    localStorage.setItem('horium_muted', String(isMuted));
  }, [isMuted]);

  const renderContent = () => {
    if (loading) return <PageLoader />;
    if (showResetPasswordModal) return <ResetPasswordForm
      hasSession={Boolean(session)}
      onCancel={() => {
        setShowResetPasswordModal(false);
        window.history.replaceState(null, '', window.location.origin);
      }}
      onComplete={() => {
        setShowResetPasswordModal(false);
        window.history.replaceState(null, '', window.location.origin);
        setView(AppView.DASHBOARD);
      }}
    />;

    if (!session || currentView === AppView.LOGIN) {
      return <LoginPage onLogin={handleLogin} />;
    }

    switch (currentView) {
      case AppView.LOGIN:
        return <LoginPage onLogin={handleLogin} />;
      case AppView.DASHBOARD:
        return (
          <DashboardPage
            displayName={session?.user?.user_metadata?.full_name || session?.user?.user_metadata?.name || session?.user?.email?.split('@')[0]?.split(/[._+-]/)[0]}
            onNewSchedule={handleNewSchedule}
            onOpenLicenses={handleOpenLicenses}
            schedules={schedules}
            onEditSchedule={handleEditSchedule}
            onDeleteSchedule={handleDeleteSchedule}
            onDuplicateSchedule={handleDuplicateSchedule}
            onViewSolutions={handleViewSolutions}
            activeLicenseStatus={activeLicenseStatus}
            isAdmin={isAdmin}
            onRefreshSchedules={() => scheduleService.getSchedules().then(setSchedules)}
          />
        );
      case AppView.ADMIN:
        return <AdminPanelPage onBack={() => setView(AppView.DASHBOARD)} />;
      case AppView.LICENSES:
        return <LicensesPage onBack={() => setView(AppView.DASHBOARD)} onStartTestMode={handleStartTestModeLanding} scheduleId={setupData.id} schedules={schedules} onCreateSchedule={handleNewSchedule} />;
      case AppView.TEST_MODE_START:
        return <TestModeStartPage onStart={handleActualStartTest} />;
      case AppView.SETUP:
        return <SetupWizard
          data={setupData}
          setData={handleUpdateData}
          activeLicenseStatus={activeLicenseStatus}
          isAdmin={isAdmin}
          onLicenseNeeded={() => setView(AppView.PLANS)}
          onHoldAutosave={holdAutosaveForGeneration}
          onReleaseAutosave={releaseAutosaveAfterGeneration}
          onPersistGenerated={persistGeneratedSchedule}
          onSaveError={setSaveError}
        />;
      case AppView.PROCESSING:
        return (
          <ProcessingPage
            onComplete={handleProcessingComplete}
            onCancel={cancelGeneration}
            isMuted={isMuted}
            progress={generationProgress}
            message={generationMessage}
          />
        );
      case AppView.RESULT:
        return (
          <TimetableResult
            data={setupData}
            setData={handleUpdateData}
            onReprocess={() => {
              handleSetupComplete();
            }}
            onLicenseNeeded={() => setView(AppView.PLANS)}
            activeLicenseStatus={activeLicenseStatus}
            isAdmin={isAdmin}
          />
        );
      case AppView.PLANS:
        return <PlansPage
          initialClasses={setupData.classes?.length || 4}
          scheduleId={setupData.id}
          schedules={schedules}
          lockClasses={Boolean(setupData.id && setupData.classes?.length)}
          onCreateSchedule={handleNewSchedule}
          onBackToStart={() => {
            audio.playClick();
            setView(AppView.DASHBOARD);
          }}
        />;
      default:
        return <LoginPage onLogin={handleLogin} />;
    }
  };

  return (
    <Layout
      user={session?.user}
      currentView={currentView}
      setView={(v) => {
        if (!session && v !== AppView.LOGIN) return;
        audio.playClick();
        if (v === AppView.SETUP && !setupData.id) {
          if (schedules.length > 0) {
            void handleEditSchedule(schedules[0]);
          } else {
            void handleNewSchedule();
          }
          return;
        }
        setView(v);
      }}
      hideNav={showResetPasswordModal || !session || currentView === AppView.LOGIN}
      isAdmin={isAdmin}
      onLogout={handleLogout}
      isMuted={isMuted}
      setIsMuted={handleSetMuted}
    >
      <Suspense fallback={<PageLoader />}>
        {renderContent()}
      </Suspense>

      {/* Persistence Notifications */}
      {session && currentView !== AppView.LOGIN && (
        <div className="fixed bottom-6 right-6 flex flex-col gap-2 z-[9999] pointer-events-none">
          {isSaving && (
            <div className="bg-primary/95 text-white px-4 py-2 rounded-full shadow-lg flex items-center gap-2 text-xs font-bold animate-in fade-in slide-in-from-bottom-2 pointer-events-auto">
              <div className="size-1.5 bg-white rounded-full animate-pulse"></div>
              Sincronizando...
            </div>
          )}
          {saveError && (
            <div className="bg-red-500 text-white px-4 py-3 rounded-xl shadow-2xl flex items-center gap-3 text-xs font-bold animate-in slide-in-from-right pointer-events-auto">
              <span className="material-symbols-outlined text-lg">error</span>
              <div>
                <p>{saveError}</p>
                <button
                  onClick={async () => {
                    if (saveError.includes('outra aba')) {
                      try {
                        const fresh = await scheduleService.getSchedules();
                        setSchedules(fresh);
                        const match = fresh.find(s => s.id === setupData.id);
                        if (match) {
                          markSetupAsSaved(match);
                          setSetupData(match);
                        }
                        setSaveError(null);
                      } catch {
                        window.location.reload();
                      }
                      return;
                    }
                    if (currentView === AppView.PROCESSING) {
                      void handleProcessingComplete();
                      return;
                    }
                    setSetupData(prev => ({ ...prev }));
                  }}
                  className="underline mt-1 hover:text-white/80"
                >
                  {saveError.includes('outra aba') ? 'Recarregar dados' : 'Tentar novamente'}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

    </Layout>
  );
};

export default App;