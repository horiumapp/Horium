import React, { useEffect, useState } from 'react';
import { authService } from '../services/authService';
import { AuthAction, AuthFeedback, AuthHeading, AuthIcon } from './auth/AuthFrame';

interface EmailVerificationFormProps { email: string; onBack: () => void; onSuccess?: () => void }
export function EmailVerificationForm({ email, onBack }: EmailVerificationFormProps) {
  const [resending, setResending] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setTimeout(() => setCooldown(c => Math.max(0, c - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [cooldown]);
  const resend = async () => {
    if (cooldown > 0 || resending) return;
    setError(''); setMessage(''); setResending(true);
    try {
      await authService.resendOTP(email);
      setMessage('Novo link enviado. Verifique sua caixa de entrada.');
      setCooldown(60);
    }
    catch (err) { setError(authService.translateError(err)); }
    finally { setResending(false); }
  };
  return <div className="ha-view">
    <AuthHeading title="Confirme seu e-mail">Abra o link de verificação que enviamos para o endereço abaixo.</AuthHeading>
    <div className="ha-recipient"><AuthIcon name="mail"/><strong>{email}</strong></div>
    <p className="ha-help">Depois de confirmar, volte para entrar na sua conta. Se o e-mail não chegou, confira também a pasta de spam.</p>
    <AuthFeedback>{error}</AuthFeedback><AuthFeedback success>{message}</AuthFeedback>
    <AuthAction type="button" onClick={onBack}>Voltar para o login</AuthAction>
    <div className="ha-switch">Não recebeu? <button disabled={resending || cooldown > 0} onClick={resend} className="ha-link">{resending ? 'Reenviando…' : cooldown > 0 ? `Reenviar em ${cooldown}s` : 'Reenviar e-mail'}</button></div>
  </div>;
}
