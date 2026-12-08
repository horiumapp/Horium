import React, { useEffect, useRef, useState } from 'react';
import { AppView } from '../types';
import type { AppNotification } from '../services/notificationService';
import Brand from './Brand';
import './workspace.css';

type Props = {
  children: React.ReactNode; currentView: AppView; setView: (view: AppView) => void;
  isAdmin: boolean; userEmail: string; isDarkMode: boolean; toggleTheme: () => void;
  notifications: AppNotification[]; pendingApprovalsCount: number; onRead: (id: string) => Promise<void>;
  onReadAll: () => Promise<void>; isMuted?: boolean; setIsMuted?: (muted: boolean) => void;
  onLogout?: () => void;
};
const primary = [
  { view: AppView.DASHBOARD, label: 'Visão geral', icon: 'space_dashboard' },
  { view: AppView.SETUP, label: 'Gerador de horários', icon: 'calendar_month' },
];
const account = [
  { view: AppView.LICENSES, label: 'Minhas licenças', icon: 'verified_user' },
  { view: AppView.PLANS, label: 'Planos', icon: 'credit_card' },
];
const admin = { view: AppView.ADMIN, label: 'Administração', icon: 'admin_panel_settings' };
const Icon = ({ name }: { name: string }) => <span className="material-symbols-outlined" aria-hidden="true">{name}</span>;

export default function WorkspaceShell(p: Props) {
  const [panel, setPanel] = useState<'notifications' | 'profile' | null>(null);
  const [readError, setReadError] = useState('');
  const controls = useRef<HTMLDivElement>(null);
  const drawer = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const pending = p.isAdmin ? p.pendingApprovalsCount : 0;
  const unread = p.notifications.filter(n => !n.is_read).length;
  const currentLabel = [...primary, ...account, admin].find(i => i.view === p.currentView)?.label ??
    (p.currentView === AppView.RESULT ? 'Grade semanal' : p.currentView === AppView.PROCESSING ? 'Geração em andamento' : 'Modo de teste');
  useEffect(() => {
    if (!panel) return;
    const outside = (e: PointerEvent) => { if (!controls.current?.contains(e.target as Node)) setPanel(null); };
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') { setPanel(null); trigger.current?.focus(); } };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape); };
  }, [panel]);
  function navigate(view: AppView) {
    drawer.current?.close(); setPanel(null); p.setView(view);
    if (view !== p.currentView) window.scrollTo({ top: 0, behavior: 'instant' });
  }
  function toggle(which: NonNullable<typeof panel>, el: HTMLButtonElement) {
    trigger.current = el; setPanel(panel === which ? null : which);
  }
  async function mark(id?: string) {
    setReadError('');
    try { if (id) await p.onRead(id); else await p.onReadAll(); }
    catch { setReadError('Não foi possível marcar como lida. Tente novamente.'); }
  }
  const navItem = (i: typeof admin) => <button key={i.view} type="button" className="ws-link"
    aria-current={p.currentView === i.view ? 'page' : undefined} onClick={() => navigate(i.view)}>
    <Icon name={i.icon}/>{i.label}{i.view === AppView.ADMIN && pending > 0 && <span className="ws-count">{pending}</span>}
  </button>;
  const rail = <>
    <button className="ws-brand" onClick={() => navigate(AppView.DASHBOARD)} aria-label="Horium, visão geral"><Brand/></button>
    <nav aria-label="Navegação principal"><p>Workspace</p>{primary.map(navItem)}<p>Conta</p>{account.map(navItem)}{p.isAdmin && navItem(admin)}</nav>
    <div className="ws-rail-foot"><Icon name="school"/><span>Planejamento escolar</span></div>
  </>;
  return <div className="ws-shell">
    <a className="ws-skip" href="#workspace-main">Pular para o conteúdo</a>
    <aside className="ws-rail no-print">{rail}</aside>
    <dialog ref={drawer} aria-label="Navegação" className="ws-drawer no-print" onClick={e => { if (e.target === e.currentTarget) drawer.current?.close(); }}>
      <div className="ws-drawer-inner"><button className="ws-drawer-close ws-icon" aria-label="Fechar menu" onClick={() => drawer.current?.close()}><Icon name="close"/></button>{rail}</div>
    </dialog>
    <div className="ws-body">
      <header className="ws-bar no-print"><div className="ws-path"><button className="ws-menu ws-icon" aria-label="Abrir navegação" onClick={() => drawer.current?.showModal()}><Icon name="menu"/></button>
        <span className="ws-path-parent">Workspace <span>/</span></span><strong>{currentLabel}</strong></div>
        <div className="ws-tools" ref={controls}>
          <button className="ws-icon" title={p.isDarkMode ? 'Ativar tema claro' : 'Ativar tema escuro'} aria-label={p.isDarkMode ? 'Ativar tema claro' : 'Ativar tema escuro'} onClick={p.toggleTheme}><Icon name={p.isDarkMode ? 'light_mode' : 'dark_mode'}/></button>
          <button className="ws-icon" aria-label={`Notificações, ${unread} não lidas`} title="Notificações" aria-expanded={panel === 'notifications'} onClick={e => toggle('notifications', e.currentTarget)}><Icon name="notifications"/>{(unread > 0 || pending > 0) && <i/>}</button>
          <button className="ws-avatar" title={p.userEmail} aria-label={`Conta de ${p.userEmail}`} aria-expanded={panel === 'profile'} onClick={e => toggle('profile', e.currentTarget)}>{p.userEmail.slice(0, 1).toLocaleUpperCase('pt-BR')}</button>
          {panel === 'notifications' && <section className="ws-pop" aria-label="Central de notificações"><div className="ws-pop-head"><strong>Notificações</strong>{unread > 0 && <button onClick={() => mark()}>Ler todas</button>}</div>
            {pending > 0 && <button className="ws-note" onClick={() => navigate(AppView.ADMIN)}>{pending} solicitação(ões) de licença para analisar</button>}
            {!pending && !p.notifications.length && <p className="ws-empty">Nenhuma notificação por enquanto.</p>}
            {p.notifications.map(n => <button className="ws-note" key={n.id} data-unread={!n.is_read} onClick={() => !n.is_read && mark(n.id)}>
              <strong>{n.title}</strong><span>{n.message}</span><small>{new Date(n.created_at).toLocaleDateString('pt-BR')}</small></button>)}
            {readError && <p role="alert">{readError}</p>}
          </section>}
          {panel === 'profile' && <section className="ws-pop ws-profile" aria-label="Perfil"><div className="ws-pop-head"><strong>{p.userEmail}</strong></div>
            <button onClick={() => p.setIsMuted?.(!p.isMuted)}><Icon name={p.isMuted ? 'volume_off' : 'volume_up'}/>{p.isMuted ? 'Ativar som' : 'Silenciar som'}</button>
            <button onClick={p.onLogout}><Icon name="logout"/>Sair da conta</button></section>}
        </div>
      </header>
      <main id="workspace-main" tabIndex={-1} className="ws-content">{p.children}</main>
    </div>
  </div>;
}
