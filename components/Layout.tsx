import React, { useEffect, useState } from 'react';
import { AppView } from '../types';
import { notificationService, type AppNotification } from '../services/notificationService';
import { adminLicenseService } from '../services/adminLicenseService';
import WorkspaceShell from './WorkspaceShell';

interface LayoutProps {
  children: React.ReactNode;
  currentView: AppView;
  setView: (view: AppView) => void;
  hideNav?: boolean;
  user?: { id: string; email?: string } | null;
  onLogout?: () => void;
  isMuted?: boolean;
  setIsMuted?: (muted: boolean) => void;
  isAdmin?: boolean;
}

export default function Layout({ hideNav, user, isAdmin: isAdminProp, ...props }: LayoutProps) {
  const [isDarkMode, setDark] = useState(() => document.documentElement.classList.contains('dark'));
  const [resolvedAdmin, setAdmin] = useState(false);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [pendingApprovalsCount, setPending] = useState(0);
  const userId = user?.id;
  const isAdmin = isAdminProp ?? resolvedAdmin;
  useEffect(() => {
    let active = true;
    if (!userId || hideNav) {
      setAdmin(false); setPending(0); setNotifications([]);
      return;
    }
    notificationService.getNotifications(userId)
      .then(items => { if (active) setNotifications(items); })
      .catch(() => { if (active) setNotifications([]); });
    const adminCheck = isAdminProp !== undefined
      ? Promise.resolve(isAdminProp)
      : adminLicenseService.isCurrentUserAdmin();
    adminCheck.then(async allowed => {
      if (!active) return;
      setAdmin(allowed);
      const count = allowed ? await adminLicenseService.getPendingLicensesCount().catch(() => 0) : 0;
      if (active) setPending(count);
    }).catch(() => { if (active) { setAdmin(false); setPending(0); } });
    return () => { active = false; };
  }, [userId, hideNav, isAdminProp]);

  if (hideNav) return <main className="flex min-h-screen flex-col">{props.children}</main>;
  return <WorkspaceShell {...props} isAdmin={isAdmin} userEmail={user?.email || 'Usuário Horium'}
    isDarkMode={isDarkMode} toggleTheme={() => {
      const dark = !isDarkMode; setDark(dark);
      document.documentElement.classList.toggle('dark', dark);
      localStorage.setItem('horium-theme', dark ? 'dark' : 'light');
    }}
    notifications={notifications} pendingApprovalsCount={pendingApprovalsCount}
    onRead={async id => {
      if (!await notificationService.markAsRead(id)) throw new Error('Notification update failed');
      setNotifications(prev => prev.map(n => n.id === id ? { ...n, is_read: true } : n));
    }}
    onReadAll={async () => {
      if (!userId || !await notificationService.markAllAsRead(userId)) throw new Error('Notification update failed');
      setNotifications(prev => prev.map(n => ({ ...n, is_read: true })));
    }}
  />;
}
