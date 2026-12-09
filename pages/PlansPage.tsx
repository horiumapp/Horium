import React, { useState, useMemo, useEffect } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { generatePixPayload } from '../utils/pix';
import { Button } from '../components/ui/Button';
import { supabase } from '../services/supabaseClient';
import { pricingService, PLAN_OPTIONS, PlanDuration } from '../services/pricingService';
import { toPublicError } from '../utils/publicError';
import { receiptContentType, receiptFileProblem, receiptFileProblemAsync } from '../utils/safeMedia';
import { SetupData } from '../types';
import '../components/licenses/LicenseWorkspace.css';

const DURATION_OPTIONS = PLAN_OPTIONS;
const FULL_PRICE_TABLE = pricingService.generatePriceTable();

interface PlansPageProps {
  initialClasses?: number;
  scheduleId?: string;
  schedules?: SetupData[];
  lockClasses?: boolean;
  onBackToStart?: () => void;
  onCreateSchedule?: () => void;
}

const PlansPage: React.FC<PlansPageProps> = ({
  initialClasses = 4,
  scheduleId,
  schedules = [],
  lockClasses = false,
  onBackToStart,
  onCreateSchedule
}) => {
  const availableSchedules = useMemo(
    () => schedules.filter((s): s is SetupData & { id: string } => Boolean(s.id)),
    [schedules]
  );
  const [selectedScheduleId, setSelectedScheduleId] = useState<string>(() =>
    scheduleId || (availableSchedules.length === 1 ? availableSchedules[0].id : '')
  );

  useEffect(() => {
    if (scheduleId) {
      setSelectedScheduleId(scheduleId);
    } else if (!selectedScheduleId && availableSchedules.length === 1) {
      setSelectedScheduleId(availableSchedules[0].id);
    }
  }, [scheduleId, availableSchedules, selectedScheduleId]);

  const activeSchedule = useMemo(
    () => availableSchedules.find(s => s.id === selectedScheduleId),
    [availableSchedules, selectedScheduleId]
  );
  const effectiveScheduleId = scheduleId || selectedScheduleId;
  const minClassesForSchedule = Math.max(1, activeSchedule?.classes?.length || (lockClasses ? initialClasses : 1));

  const [step, setStep] = useState<'SELECTION' | 'SUMMARY'>('SELECTION');
  const [numClasses, setNumClasses] = useState(Math.max(1, Math.min(100, initialClasses)));
  const [duration, setDuration] = useState<PlanDuration>('06 meses');
  const [showPriceTable, setShowPriceTable] = useState(false);

  // Pix specific states
  const [timeLeft, setTimeLeft] = useState(15 * 60); // 15 minutes
  const [isExpired, setIsExpired] = useState(false);
  const [paymentStatus, setPaymentStatus] = useState<'pending' | 'upload_receipt' | 'verifying' | 'success' | 'under_review'>('pending');
  const [copied, setCopied] = useState(false);
  const [receiptFile, setReceiptFile] = useState<File | null>(null);

  useEffect(() => {
    if (numClasses < minClassesForSchedule) {
      setNumClasses(Math.min(100, minClassesForSchedule));
    }
  }, [minClassesForSchedule, numClasses]);

  const totalPrice = useMemo(() => {
    return pricingService.calculatePrice(numClasses, duration);
  }, [numClasses, duration]);

  const pixKey = (import.meta.env.VITE_PIX_KEY || '').trim();
  const pixPayload = useMemo(
    () => (pixKey ? generatePixPayload(pixKey, totalPrice) : ''),
    [pixKey, totalPrice]
  );

  useEffect(() => {
    if (step !== 'SUMMARY' || paymentStatus === 'success' || paymentStatus === 'verifying' || paymentStatus === 'upload_receipt' || paymentStatus === 'under_review' || isExpired) return;

    const timer = setInterval(() => {
      setTimeLeft((prev) => {
        if (prev <= 1) {
          clearInterval(timer);
          setIsExpired(true);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => clearInterval(timer);
  }, [step, paymentStatus, isExpired]);

  const formatTime = (seconds: number) => {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };

  const handleCopyPix = () => {
    if (!pixPayload) return;
    navigator.clipboard.writeText(pixPayload);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleGenerateNewPix = () => {
    setTimeLeft(15 * 60);
    setIsExpired(false);
  };

  const handleBackToSelection = () => {
    setStep('SELECTION');
    setTimeLeft(15 * 60);
    setIsExpired(false);
    setPaymentStatus('pending');
    setReceiptFile(null);
  };

  const handleEnterSummary = () => {
    if (!effectiveScheduleId) {
      alert('Selecione ou crie uma grade de horários antes de continuar para o pagamento.');
      return;
    }
    setTimeLeft(15 * 60);
    setIsExpired(false);
    setPaymentStatus('pending');
    setReceiptFile(null);
    setStep('SUMMARY');
  };

  const handleUploadReceipt = async () => {
    if (!receiptFile) return;
    if (!effectiveScheduleId) {
      alert('Selecione uma grade de horários válida antes de enviar o comprovante.');
      setPaymentStatus('upload_receipt');
      return;
    }

    setPaymentStatus('verifying');
    let uploadedPath: string | null = null;

    try {
      const { data: userData, error: userError } = await supabase.auth.getUser();
      if (userError || !userData.user) {
        alert("Sessão inválida. Por favor, faça login novamente.");
        setPaymentStatus('upload_receipt');
        return;
      }

      const receiptProblem = await receiptFileProblemAsync(receiptFile);
      if (receiptProblem) {
        alert(receiptProblem);
        setPaymentStatus('upload_receipt');
        return;
      }
      const rawExt = (receiptFile.name.split('.').pop() || '').toLowerCase();
      const fileExt = rawExt === 'jpeg' ? 'jpg' : rawExt;
      const filePath = `${userData.user.id}/${Date.now()}_${crypto.randomUUID()}.${fileExt}`;

      const { error: uploadError } = await supabase.storage
        .from('receipts')
        .upload(filePath, receiptFile, {
          cacheControl: '3600',
          upsert: false,
          contentType: receiptContentType(receiptFile)
        });

      if (uploadError) {
        console.error("Upload error:", uploadError);
        alert("Erro no upload do comprovante. Verifique o arquivo e tente novamente.");
        setPaymentStatus('upload_receipt');
        return;
      }

      uploadedPath = filePath;

      // Cria o pedido de licença exclusivamente via RPC segura request_license_order (Prevenção de Adulteração de Preço)
      const { error: rpcError } = await supabase.rpc('request_license_order', {
        p_schedule_id: effectiveScheduleId,
        p_duration: duration,
        p_classes_amount: numClasses,
        p_receipt_path: filePath
      });

      if (rpcError) {
        console.error("RPC request_license_order falhou:", rpcError);
        await supabase.storage.from('receipts').remove([filePath]).catch(() => undefined);
        uploadedPath = null;
        alert(toPublicError(rpcError, 'Falha na validação do pedido no servidor.'));
        setPaymentStatus('upload_receipt');
        return;
      }

      setPaymentStatus('under_review');
    } catch (err) {
      console.error("Erro no processamento do comprovante:", err);
      if (uploadedPath) {
        await supabase.storage.from('receipts').remove([uploadedPath]).catch(() => undefined);
      }
      alert(toPublicError(err, 'Erro ao enviar o comprovante. Tente novamente.'));
      setPaymentStatus('upload_receipt');
    }
  };

  const formatCurrency = (value: number) => {
    return value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  };

  const renderSelection = () => (
    <div className="lw-plan lw-surface overflow-hidden">
      <header className="lw-mast lw-plan-header !rounded-none">
        <div>
          <h1 className="lw-title">Adquirir licença</h1>
          <p>Escolha o número de turmas e compare o valor de cada plano.</p>
        </div>
        <button
          onClick={() => setShowPriceTable(true)}
          className="lw-table-link"
        >
          <span className="material-symbols-outlined text-base">table_chart</span>
          Tabela de Preços
        </button>
      </header>

      <div className="lw-plan-body">
        {!scheduleId && (
          <div>
            <h2 className="lw-subtitle mb-3">Grade vinculada à licença</h2>
            {availableSchedules.length > 0 ? (
              <select
                value={selectedScheduleId}
                onChange={(e) => {
                  const nextId = e.target.value;
                  setSelectedScheduleId(nextId);
                  const chosen = availableSchedules.find(s => s.id === nextId);
                  const count = chosen?.classes?.length || 1;
                  if (count > numClasses) setNumClasses(Math.min(100, count));
                }}
                className="h-11 w-full rounded-xl border border-gray-200 bg-white px-3 text-sm font-semibold text-gray-800 outline-none focus:border-primary focus:ring-4 focus:ring-primary/10 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
              >
                <option value="">Selecione uma grade de horários...</option>
                {availableSchedules.map(s => (
                  <option key={s.id} value={s.id}>
                    {s.institution?.name || 'Horário sem nome'} ({s.classes?.length || 0} turma{(s.classes?.length || 0) === 1 ? '' : 's'})
                  </option>
                ))}
              </select>
            ) : (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800/50 dark:bg-amber-950/30 dark:text-amber-200">
                <p className="font-semibold">Crie uma grade antes de contratar a licença.</p>
                <p className="mt-1 text-xs opacity-90">A licença fica vinculada a um horário específico da instituição.</p>
                {onCreateSchedule && (
                  <button type="button" onClick={onCreateSchedule} className="mt-3 rounded-lg bg-primary px-3 py-1.5 text-xs font-bold text-white hover:brightness-95">
                    Criar horário agora
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        <div>
          <h2 className="lw-subtitle mb-3">Quantidade de turmas{lockClasses ? ` · ${numClasses}` : ''}</h2>
          <div className="lw-quantities">
            {Array.from({ length: 30 }, (_, i) => i + 1).map(n => {
              const isSelected = numClasses === n;
              const isDisabled = lockClasses ? !isSelected : n < minClassesForSchedule;
              return (
                <button
                  key={n}
                  onClick={() => !isDisabled && setNumClasses(n)}
                  disabled={isDisabled}
                  aria-pressed={isSelected}
                >
                  {n}
                </button>
              );
            })}
          </div>
          {!lockClasses && (
            <div className="mt-3 flex items-center gap-3 text-xs text-gray-600 dark:text-gray-300">
              <label htmlFor="custom-classes-count" className="font-semibold">Ou digite a quantidade (até 100):</label>
              <input
                id="custom-classes-count"
                type="number"
                min={minClassesForSchedule}
                max={100}
                value={numClasses}
                onChange={(e) => {
                  const raw = parseInt(e.target.value, 10);
                  if (!Number.isNaN(raw)) {
                    setNumClasses(Math.max(minClassesForSchedule, Math.min(100, raw)));
                  }
                }}
                className="h-9 w-24 rounded-lg border border-gray-200 bg-white px-2.5 text-sm font-bold text-gray-900 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
              />
            </div>
          )}
        </div>

        <div>
          <h2 className="lw-subtitle mb-3">Duração da licença</h2>
          <div className="lw-plan-options">
            {DURATION_OPTIONS.map(opt => (
              <button
                key={opt.label}
                onClick={() => setDuration(opt.label)}
                aria-pressed={duration === opt.label}
                className="lw-plan-option"
              >
                <span className="lw-radio" aria-hidden="true" />
                <span className="font-semibold">{opt.label}</span>
                <strong>{formatCurrency(pricingService.calculatePrice(numClasses, opt.label))}</strong>
                <span className="lw-meta">{formatCurrency(opt.pricePerClass)} por turma</span>
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="lw-plan-footer">
        <div>
          <p className="lw-meta">Total para {numClasses} {numClasses === 1 ? 'turma' : 'turmas'} · {duration}</p>
          <p className="lw-total">{formatCurrency(totalPrice)}</p>
        </div>
        <div className="flex items-center gap-6">
          <button
            onClick={onBackToStart}
            className="lw-meta hover:underline"
          >
            Voltar
          </button>
          <button
            onClick={handleEnterSummary}
            disabled={!effectiveScheduleId}
            className="lw-cta disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Continuar
            <span className="material-symbols-outlined text-base group-hover:translate-x-1 transition-transform">arrow_forward</span>
          </button>
        </div>
      </div>
    </div>
  );

  const renderSummary = () => {
    const renderPaymentContent = () => {
      if (paymentStatus === 'under_review') {
        return (
          <div className="flex flex-col items-center justify-center my-auto space-y-6 bg-white dark:bg-gray-900 border border-yellow-200 dark:border-yellow-800/50 rounded-[32px] shadow-xl p-10 text-center animate-in fade-in zoom-in-95">
            <div className="w-20 h-20 bg-yellow-100 dark:bg-yellow-900/40 rounded-full flex items-center justify-center mx-auto mb-4 scale-in-center">
              <span className="material-symbols-outlined text-5xl text-yellow-600 dark:text-yellow-400">pending_actions</span>
            </div>
            <div className="space-y-3">
              <h2 className="text-3xl font-black text-gray-800 dark:text-gray-100 tracking-tight">Comprovante Recebido!</h2>
              <p className="text-gray-600 dark:text-gray-400 text-base max-w-sm mx-auto leading-relaxed">
                O seu comprovante foi enviado com sucesso e está <strong>em análise</strong> pela nossa equipe. A licença para <strong>{numClasses} Turmas ({duration})</strong> será liberada assim que o pagamento for confirmado.
              </p>
            </div>
            <div className="pt-6 w-full">
              <Button onClick={onBackToStart} className="w-full h-14 text-lg shadow-lg border-2 border-primary/20 hover:border-primary/50">
                Voltar para o Início
              </Button>
            </div>
          </div>
        );
      }

      if (paymentStatus === 'success') {
        return (
          <div className="flex flex-col items-center justify-center my-auto space-y-6 bg-white dark:bg-gray-900 border border-green-200 dark:border-green-800/50 rounded-[32px] shadow-xl p-10 text-center animate-in fade-in zoom-in-95">
            <div className="w-20 h-20 bg-green-100 dark:bg-green-900/40 rounded-full flex items-center justify-center mx-auto mb-4 scale-in-center">
              <span className="material-symbols-outlined text-5xl text-green-600 dark:text-green-400">check_circle</span>
            </div>
            <div className="space-y-2">
              <h2 className="text-3xl font-black text-gray-800 dark:text-gray-100 tracking-tight">Pagamento Aprovado!</h2>
              <p className="text-gray-600 dark:text-gray-400 text-base">
                Sua licença para <strong>{numClasses} Turmas</strong> foi liberada com sucesso.
              </p>
            </div>
            <div className="pt-6 w-full">
              <Button onClick={onBackToStart} className="w-full h-14 text-lg shadow-lg">
                Acessar a Plataforma
              </Button>
            </div>
          </div>
        );
      }

      if (paymentStatus === 'verifying') {
        return (
          <div className="flex flex-col items-center justify-center my-auto space-y-8 bg-white dark:bg-gray-900 border border-blue-200 dark:border-blue-800/50 rounded-[32px] shadow-xl p-10 text-center animate-in fade-in zoom-in-95">
            <div className="w-24 h-24 bg-blue-100 dark:bg-blue-900/40 rounded-full flex items-center justify-center mx-auto mb-4 animate-spin-slow">
              <span className="material-symbols-outlined text-5xl text-blue-600 dark:text-blue-400 animate-pulse">sync</span>
            </div>
            <div className="space-y-3">
              <h2 className="text-2xl font-black text-gray-800 dark:text-gray-100 tracking-tight">Analisando Comprovante</h2>
              <p className="text-gray-600 dark:text-gray-400 text-base max-w-[280px] mx-auto">
                Aguarde um momento enquanto verificamos o envio do seu arquivo...
              </p>
            </div>
            <div className="w-full bg-gray-100 dark:bg-gray-800 h-2 rounded-full overflow-hidden">
              <div className="bg-blue-500 h-full w-1/2 rounded-full animate-progress-indeterminate"></div>
            </div>
          </div>
        );
      }

      if (paymentStatus === 'upload_receipt') {
        return (
          <div className="flex flex-col my-auto space-y-6 bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-[32px] shadow-xl p-8 animate-in fade-in zoom-in-95 h-full max-h-[100%]">
            <div className="flex items-center gap-4 border-b border-gray-100 dark:border-gray-800 pb-4">
              <button onClick={() => setPaymentStatus('pending')} className="p-2 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-full transition-all shrink-0">
                <span className="material-symbols-outlined">arrow_back</span>
              </button>
              <h2 className="text-xl font-bold truncate">Enviar Comprovante</h2>
            </div>

            <div className="w-full flex-1 border-2 border-dashed border-gray-300 dark:border-gray-700 hover:border-primary/50 rounded-2xl p-6 flex flex-col items-center justify-center space-y-4 bg-gray-50/50 dark:bg-gray-800/20 hover:bg-gray-50 dark:hover:bg-gray-800/50 transition-all relative cursor-pointer group">
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp,application/pdf"
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer z-10"
                onChange={(e) => {
                  const selected = e.target.files?.[0];
                  e.target.value = '';
                  if (!selected) return;
                  const problem = receiptFileProblem(selected);
                  if (problem) {
                    setReceiptFile(null);
                    alert(problem);
                    return;
                  }
                  setReceiptFile(selected);
                }}
              />
              <div className={`w-16 h-16 rounded-full flex items-center justify-center transition-transform group-hover:scale-110 shadow-sm ${receiptFile ? 'bg-green-100 dark:bg-green-900/30 text-green-600' : 'bg-primary/10 text-primary'}`}>
                <span className="material-symbols-outlined text-3xl">
                  {receiptFile ? 'task' : 'upload_file'}
                </span>
              </div>
              <div className="text-center space-y-1 z-0">
                <p className={`font-bold text-base ${receiptFile ? 'text-green-700 dark:text-green-400' : 'text-gray-800 dark:text-gray-200'}`}>
                  {receiptFile ? receiptFile.name : 'Clique para selecionar arquivo'}
                </p>
                <p className="text-xs font-medium text-gray-500">
                  {receiptFile ? 'Clique em Enviar para continuar' : 'PDF ou Imagem (Max 5MB)'}
                </p>
              </div>
            </div>

            <div className="pt-2 flex flex-col gap-3 shrink-0">
              <Button
                onClick={handleUploadReceipt}
                className="w-full h-12 text-sm shadow-xl"
                disabled={!receiptFile}
              >
                <span className="material-symbols-outlined mr-2 text-base">send</span>
                Enviar para Verificação
              </Button>
              <Button
                variant="secondary"
                className="w-full border-gray-200 dark:border-gray-700 h-10 text-sm"
                onClick={() => setPaymentStatus('pending')}
              >
                Cancelar
              </Button>
            </div>
          </div>
        );
      }

      const showUploadOption = timeLeft <= (15 * 60) - 30;

      return (
        <div className="flex flex-col items-center justify-center my-auto space-y-6 w-full flex-1">
          {!isExpired ? (
            <div className="flex flex-col items-center bg-white dark:bg-gray-900 p-8 rounded-[32px] border border-gray-100 dark:border-gray-800 shadow-xl animate-in fade-in zoom-in-95 w-full max-w-sm">
              <div className="flex items-center gap-2 text-orange-600 font-bold bg-orange-100 dark:bg-orange-900/30 px-3 py-1.5 rounded-full text-xs mb-4">
                <span className="material-symbols-outlined text-[14px]">timer</span>
                Expira em {formatTime(timeLeft)}
              </div>

              {pixPayload ? (
              <div className="bg-white p-4 rounded-xl shadow-sm border border-gray-100 mb-4">
                <QRCodeSVG value={pixPayload} size={180} level="M" />
              </div>
              ) : (
              <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200 rounded-xl p-4 mb-4 text-center">
                <p className="font-black text-sm">Cobrança PIX indisponível</p>
                <p className="text-xs font-medium mt-1">A chave de recebimento não foi configurada neste ambiente.</p>
              </div>
              )}

              <div className="text-center w-full">
                <p className="font-black text-xl text-gray-900 dark:text-gray-100 tracking-tight">{pixPayload ? 'Escaneie o QR Code' : 'Pagamento indisponível'}</p>
                <p className="text-xs font-bold text-gray-500 max-w-[220px] mx-auto mt-1 mb-4">{pixPayload ? 'Abra o app do seu banco e escolha pagar via PIX QR Code.' : 'Defina VITE_PIX_KEY no build antes de gerar uma cobrança.'}</p>

                {pixPayload && <div className="w-full space-y-1.5 text-left mb-2">
                  <label className="text-[10px] font-bold text-gray-500 uppercase ml-1">Pix Copia e Cola:</label>
                  <div className="flex gap-2">
                    <div className="flex-1 bg-gray-50 dark:bg-gray-950 text-gray-500 dark:text-gray-400 text-[10px] p-2.5 rounded-lg overflow-hidden text-ellipsis whitespace-nowrap font-mono border border-dashed border-gray-200 dark:border-gray-800">
                      {pixPayload}
                    </div>
                    <Button variant={copied ? 'primary' : 'secondary'} onClick={handleCopyPix} disabled={!pixPayload} className={`shrink-0 flex items-center justify-center p-0 w-10 h-10 ${copied ? 'bg-green-500 hover:bg-green-600 border-green-500 text-white' : ''}`}>
                      <span className="material-symbols-outlined text-sm">{copied ? 'check' : 'content_copy'}</span>
                    </Button>
                  </div>
                </div>}

                {pixPayload && showUploadOption && (
                  <div className="w-full mt-4 pt-4 border-t border-gray-100 dark:border-gray-800 animate-in fade-in slide-in-from-bottom-2">
                    <div className="bg-blue-50/80 dark:bg-blue-900/10 rounded-xl p-4 border border-blue-100 dark:border-blue-800/30 flex flex-col items-center text-center space-y-2">
                      <p className="text-xs font-bold text-blue-800 dark:text-blue-300">
                        Já pagou e não atualizou?
                      </p>
                      <Button
                        variant="primary"
                        className="w-full bg-blue-600 hover:bg-blue-700 text-white shadow-md border-0 h-10 text-xs"
                        onClick={() => setPaymentStatus('upload_receipt')}
                      >
                        <span className="material-symbols-outlined text-sm mr-2">receipt_long</span>
                        Envie o comprovante
                      </Button>
                    </div>
                  </div>
                )}
              </div>

              <div className="w-full pt-4 mt-2">
                <Button
                  variant="secondary"
                  onClick={handleBackToSelection}
                  className="w-full py-3 border-2 border-gray-200 dark:border-gray-800 hover:border-gray-300 dark:hover:border-gray-700 rounded-[14px] font-black text-[10px] uppercase tracking-widest text-gray-600 dark:text-gray-400 transition-all h-auto"
                >
                  Alterar Turmas ou Plano
                </Button>
              </div>
            </div>
          ) : (
            <div className="text-center flex flex-col items-center justify-center bg-white dark:bg-gray-900 border border-gray-100 dark:border-gray-800 shadow-xl rounded-[32px] p-10 w-full max-w-sm h-full">
              <div className="w-20 h-20 bg-red-100 dark:bg-red-900/30 rounded-full flex items-center justify-center mx-auto mb-4 animate-in zoom-in">
                <span className="material-symbols-outlined text-4xl text-red-600 dark:text-red-400">error</span>
              </div>
              <p className="font-black text-gray-800 dark:text-gray-200 text-2xl tracking-tight mb-2">QR Code Expirado</p>
              <p className="text-sm font-medium text-gray-500 max-w-[200px] mx-auto mb-6">O tempo limite para pagamento encerrou-se.</p>
              <Button onClick={handleGenerateNewPix} className="w-full h-12 shadow-md">
                Gerar Novo Código
              </Button>
              <Button variant="ghost" onClick={handleBackToSelection} className="w-full mt-2 text-xs text-gray-500">
                Voltar
              </Button>
            </div>
          )}
        </div>
      );
    };

    return (
      <div className="lw-surface w-full max-w-[1000px] overflow-hidden flex flex-col md:flex-row">
        {/* Lado Esquerdo: Resumo */}
        <div className="flex-[1.2] p-8 md:p-12 border-r border-gray-100 dark:border-gray-800">
          <button
            onClick={handleBackToSelection}
            className="flex items-center gap-3 mb-8 cursor-pointer hover:opacity-70 transition-opacity group"
          >
            <span className="material-symbols-outlined text-gray-900 dark:text-gray-100 group-hover:-translate-x-1 transition-transform">arrow_back</span>
            <h1 className="text-2xl font-black text-gray-900 dark:text-gray-100 tracking-tight">Resumo do Pedido</h1>
          </button>

          <div className="lw-mast mb-6">
            <span className="text-sm">Total a pagar</span>
            <div className="lw-title mt-2">{formatCurrency(totalPrice)}</div>
            <p>Licença de {duration}</p>
          </div>

          <div className="space-y-4">
            <div className="flex justify-between items-center p-5 bg-gray-50 dark:bg-gray-900/50 rounded-2xl">
              <span className="text-gray-500 dark:text-gray-400 font-bold uppercase text-[10px] tracking-widest">Turmas</span>
              <span className="text-gray-900 dark:text-gray-100 font-black tracking-tight">{numClasses} Turmas</span>
            </div>
            <button className="w-full flex justify-between items-center p-5 bg-gray-50 dark:bg-gray-900/50 rounded-2xl cursor-pointer hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors group" onClick={() => setShowPriceTable(true)}>
              <span className="text-gray-500 dark:text-gray-400 font-bold uppercase text-[10px] tracking-widest">Plano</span>
              <div className="flex items-center gap-2">
                <span className="text-gray-900 dark:text-gray-100 font-black tracking-tight">{duration}</span>
                <span className="material-symbols-outlined text-primary text-lg group-hover:scale-110 transition-transform">info</span>
              </div>
            </button>
          </div>
        </div>

        {/* Lado Direito: Pagamento */}
        <div className="flex-1 p-8 md:p-12 bg-gray-50/30 dark:bg-gray-900/10 flex flex-col overflow-y-auto">
          <div className="flex items-center justify-between mb-8 shrink-0">
            <h2 className="text-xl font-black text-gray-900 dark:text-gray-100 tracking-tight">Método de Pagamento</h2>
            <span className="text-[10px] bg-primary/10 text-primary dark:bg-primary/20 dark:text-primary-light font-black px-3 py-1 rounded-full uppercase tracking-wider flex items-center gap-1.5">
              <span className="size-1.5 rounded-full bg-primary animate-pulse"></span>
              PIX Oficial
            </span>
          </div>

          {renderPaymentContent()}
        </div>
      </div>
    );
  };

  return (
    <div className="license-workspace flex-1 p-4 md:p-8 flex items-start justify-center overflow-y-auto w-full min-h-[calc(100vh-64px)]">
      {step === 'SELECTION' ? renderSelection() : renderSummary()}

      {/* Modal Tabela de Preços */}
      {showPriceTable && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/70 backdrop-blur-md animate-in fade-in duration-300" onClick={() => setShowPriceTable(false)}>
          <div className="w-full max-w-[800px] bg-white dark:bg-gray-950 rounded-[40px] shadow-2xl overflow-hidden border border-gray-100 dark:border-gray-800 flex flex-col animate-in slide-in-from-bottom-12 duration-500" onClick={e => e.stopPropagation()}>
            <div className="bg-[#f8f9fa] dark:bg-gray-900 p-8 flex justify-between items-center border-b border-gray-100 dark:border-gray-800">
              <h2 className="text-xl font-black text-[#111418] dark:text-white uppercase tracking-tighter">Tabela de Preços Completa</h2>
              <button onClick={() => setShowPriceTable(false)} className="size-12 bg-white dark:bg-gray-800 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-full flex items-center justify-center transition-all shadow-sm border border-gray-100 dark:border-gray-700">
                <span className="material-symbols-outlined text-gray-600 dark:text-gray-400">close</span>
              </button>
            </div>

            <div className="flex-1 overflow-y-auto max-h-[60vh] p-8 scrollbar-hide">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-gray-100 dark:border-gray-800">
                    <th className="py-4 text-[10px] font-black uppercase tracking-widest text-gray-400">Qtd Turmas</th>
                    <th className="py-4 text-[10px] font-black uppercase tracking-widest text-gray-400 text-center">Tipo da Licença</th>
                    <th className="py-4 text-[10px] font-black uppercase tracking-widest text-gray-400 text-right">Valor R$</th>
                  </tr>
                </thead>
                <tbody>
                  {FULL_PRICE_TABLE.map((price, idx) => (
                    <tr key={idx} className="border-b border-gray-50 dark:border-gray-900 group hover:bg-gray-50/50 dark:hover:bg-gray-900/30 transition-colors">
                      <td className="py-5 text-sm font-bold text-gray-600 dark:text-gray-300">{price.classes}</td>
                      <td className="py-5 text-sm font-bold text-gray-600 dark:text-gray-300 text-center">{price.type}</td>
                      <td className="py-5 text-base font-black text-primary text-right tracking-tight">{price.value}</td>
                    </tr>
                  ))}
                  <tr className="bg-primary/5">
                    <td colSpan={3} className="py-4 text-center text-[9px] font-black text-primary uppercase tracking-[0.2em]">
                      E mais opções conforme sua necessidade...
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div className="p-8 bg-gray-50 dark:bg-gray-900 text-center border-t border-gray-100 dark:border-gray-800">
              <p className="text-[10px] font-black uppercase tracking-widest text-gray-400">Os valores acima são exemplos. O cálculo é automático para qualquer quantidade de turmas.</p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default PlansPage;