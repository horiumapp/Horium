import React, { useState } from 'react';
import { authService } from '../services/authService';
import { isSupabaseConfigured } from '../services/supabaseClient';
import { TermsModal } from './TermsModal';
import { AuthAction, AuthFeedback, AuthField, AuthHeading } from './auth/AuthFrame';

interface SignUpFormProps { onSuccess: (email: string) => void; onBackToLogin: () => void }
export function SignUpForm({ onSuccess, onBackToLogin }: SignUpFormProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [gender, setGender] = useState<'male' | 'female'>('female');
  const [accepted, setAccepted] = useState(false);
  const [termsOpen, setTermsOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setError('');
    if (password.length < 8) { setError('A senha deve ter pelo menos 8 caracteres.'); return; }
    if (password !== confirm) { setError('As senhas não coincidem.'); return; }
    if (!accepted) { setError('Aceite os termos de serviço para continuar.'); return; }
    if (!isSupabaseConfigured) { setError('Cadastro indisponível. Configure as credenciais do Supabase em .env.local para continuar.'); return; }
    setLoading(true);
    try { await authService.signUp(email.trim(), password, gender); onSuccess(email.trim()); }
    catch (err) { setError(authService.translateError(err)); }
    finally { setLoading(false); }
  };
  return <div className="ha-view ha-register">
    <AuthHeading title="Criar sua conta">Cadastre-se para montar a primeira grade da sua escola.</AuthHeading>
    <AuthFeedback>{error}</AuthFeedback>
    <form onSubmit={submit} className="ha-form">
      <AuthField label="E-mail" type="email" placeholder="seu@email.com" autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} required/>
      <AuthField label="Senha" type="password" placeholder="Pelo menos 8 caracteres" autoComplete="new-password" value={password} minLength={8} onChange={e => setPassword(e.target.value)} required/>
      <AuthField label="Confirmar senha" type="password" placeholder="Repita sua senha" autoComplete="new-password" value={confirm} onChange={e => setConfirm(e.target.value)} required/>
      <fieldset className="ha-profile"><legend>Representação do perfil</legend><div className="ha-segment">
        {(['female', 'male'] as const).map(value => <label key={value}><input type="radio" name="auth-profile" value={value} checked={value === gender} onChange={() => setGender(value)}/><span>{value === 'female' ? 'Mulher' : 'Homem'}</span></label>)}
      </div></fieldset>
      <div className="ha-agreement"><input id="ha-agree" type="checkbox" checked={accepted} onChange={e => setAccepted(e.target.checked)}/><span><label htmlFor="ha-agree">Li e aceito os </label><button className="ha-link" type="button" onClick={() => setTermsOpen(true)}>termos de prestação de serviço</button>.</span></div>
      <AuthAction disabled={loading}>{loading ? 'Criando conta…' : 'Criar conta'}</AuthAction>
    </form>
    <div className="ha-switch">Já tem uma conta? <button disabled={loading} className="ha-link" onClick={onBackToLogin}>Entrar</button></div>
    <TermsModal isOpen={termsOpen} onClose={() => setTermsOpen(false)} onAccept={() => { setAccepted(true); setTermsOpen(false); }} onDecline={() => { setAccepted(false); setTermsOpen(false); }}/>
  </div>;
}
