import React, { useState } from 'react';
import { authService } from '../services/authService';
import { isSupabaseConfigured } from '../services/supabaseClient';
import { SignUpForm } from '../components/SignUpForm';
import { EmailVerificationForm } from '../components/EmailVerificationForm';
import AuthFrame, { AuthAction, AuthFeedback, AuthField, AuthHeading } from '../components/auth/AuthFrame';

type Mode = 'login' | 'register' | 'verify' | 'recover';
export default function LoginPage({ onLogin }: { onLogin: () => void }) {
  const [mode, setMode] = useState<Mode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const change = (next: Mode) => { setError(''); setNotice(''); setMode(next); };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(''); setNotice('');
    if (!isSupabaseConfigured) {
      setError('Autenticação indisponível. Configure as credenciais do Supabase em .env.local para continuar.');
      return;
    }
    setLoading(true);
    try {
      if (mode === 'recover') {
        await authService.resetPassword(email.trim());
        change('login');
        setNotice('Link de recuperação enviado. Verifique sua caixa de entrada.');
      } else {
        await authService.signIn(email.trim(), password, remember);
        onLogin();
      }
    } catch (err) {
      if (mode === 'login' && err instanceof Error && err.message === 'Email not confirmed') change('verify');
      else setError(authService.translateError(err));
    } finally { setLoading(false); }
  };
  const back = () => change('login');
  return <AuthFrame>
    {mode === 'register' ? <SignUpForm onSuccess={address => { setEmail(address); setPassword(''); change('verify'); }} onBackToLogin={back}/> :
      mode === 'verify' ? <EmailVerificationForm email={email.trim()} onBack={back}/> :
      <div key={mode} className="ha-view">
        <AuthHeading title={mode === 'recover' ? 'Recuperar senha' : 'Acesse sua conta'}>
          {mode === 'recover' ? 'Informe seu e-mail para receber um link de recuperação.' : 'Entre para continuar seu planejamento escolar.'}
        </AuthHeading>
        <AuthFeedback>{error}</AuthFeedback><AuthFeedback success>{notice}</AuthFeedback>
        <form className="ha-form" onSubmit={submit}>
          <AuthField label="E-mail" type="email" autoComplete="email" placeholder="seu@email.com" value={email} onChange={e => setEmail(e.target.value)} required/>
          {mode === 'login' && <>
            <AuthField label="Senha" type="password" autoComplete="current-password" placeholder="Digite sua senha" value={password} onChange={e => setPassword(e.target.value)} required/>
            <div className="ha-options">
              <label className="ha-check"><input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)}/>Manter conexão</label>
              <button type="button" className="ha-link" disabled={loading} onClick={() => change('recover')}>Esqueci minha senha</button>
            </div>
          </>}
          <AuthAction disabled={loading}>{mode === 'recover' ? (loading ? 'Enviando…' : 'Enviar link de recuperação') : (loading ? 'Entrando…' : 'Entrar')}</AuthAction>
        </form>
        <div className="ha-switch">{mode === 'login' ? <>Ainda não tem uma conta? <button className="ha-link" disabled={loading} onClick={() => change('register')}>Criar conta</button></> :
          <button className="ha-link" disabled={loading} onClick={back}>Voltar para o login</button>}</div>
        {!isSupabaseConfigured && mode === 'login' && <details className="ha-config"><summary>Configuração do Supabase pendente</summary><p>Defina <code>VITE_SUPABASE_URL</code> e <code>VITE_SUPABASE_ANON_KEY</code> no arquivo <code>.env.local</code> para habilitar o login.</p></details>}
      </div>}
  </AuthFrame>;
}
