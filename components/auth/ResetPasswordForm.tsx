import React, { useEffect, useState } from 'react';
import { authService } from '../../services/authService';
import AuthFrame, { AuthAction, AuthFeedback, AuthField, AuthHeading } from './AuthFrame';

export default function ResetPasswordForm({ onCancel, onComplete }: { onCancel: () => void; onComplete: () => void }) {
  const [password, setPassword] = useState('');
  const [saving, setSaving] = useState(false);
  const [complete, setComplete] = useState(false);
  const [error, setError] = useState('');
  const completeRef = React.useRef(onComplete);
  completeRef.current = onComplete;
  useEffect(() => {
    if (!complete) return;
    const timer = window.setTimeout(() => completeRef.current(), 1500);
    return () => window.clearTimeout(timer);
  }, [complete]);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setSaving(true); setError('');
    try { await authService.updatePassword(password); setPassword(''); setComplete(true); }
    catch (err) { setError(authService.translateError(err)); }
    finally { setSaving(false); }
  };
  return <AuthFrame><div className="ha-view">
    <AuthHeading title="Redefinir senha">Escolha uma nova senha para acessar sua conta Horium.</AuthHeading>
    <AuthFeedback>{error}</AuthFeedback>
    {complete ? <AuthFeedback success>Senha redefinida com sucesso. Redirecionando…</AuthFeedback> : <>
      <form className="ha-form" onSubmit={submit}>
        <AuthField label="Nova senha" type="password" autoComplete="new-password" minLength={8} required value={password} onChange={e => setPassword(e.target.value)} placeholder="Pelo menos 8 caracteres"/>
        <AuthAction disabled={saving}>{saving ? 'Salvando…' : 'Salvar nova senha'}</AuthAction>
      </form>
      <div className="ha-switch"><button type="button" className="ha-link" disabled={saving} onClick={onCancel}>Cancelar</button></div>
    </>}
  </div></AuthFrame>;
}
