import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ErrorBoundary } from '../ErrorBoundary';
import ResetPasswordForm from '../auth/ResetPasswordForm';
import { EmailVerificationForm } from '../EmailVerificationForm';
import {
    sanitizeUrl,
    reportClientError,
    getRecentClientErrors,
    clearRecentClientErrors
} from '../../utils/errorReporting';

describe('errorReporting & ErrorBoundary', () => {
    beforeEach(() => {
        clearRecentClientErrors();
        vi.restoreAllMocks();
    });

    it('sanitizeUrl remove query string e fragmento com tokens sensíveis', () => {
        expect(
            sanitizeUrl('https://app.horium.com.br/reset-password?token=secret123#access_token=jwt-abc&type=recovery')
        ).toBe('https://app.horium.com.br/reset-password');
        expect(sanitizeUrl('/dashboard?tab=licenses#secret')).toBe('/dashboard');
    });

    it('reportClientError registra erro sanitizado no buffer em memória', () => {
        const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

        const report = reportClientError(new Error('Falha simulada'), { source: 'unit-test' });

        expect(consoleSpy).toHaveBeenCalledTimes(1);
        expect(report.message).toBe('Falha simulada');
        expect(report.source).toBe('unit-test');
        expect(getRecentClientErrors()).toHaveLength(1);
    });

    it('ErrorBoundary renderiza filhos normalmente e captura estado de erro via getDerivedStateFromError', () => {
        const html = renderToStaticMarkup(
            <ErrorBoundary>
                <div>Conteúdo protegido</div>
            </ErrorBoundary>
        );
        expect(html).toContain('Conteúdo protegido');
        expect(ErrorBoundary.getDerivedStateFromError(new Error('boom'))).toEqual({ hasError: true });
    });
});

describe('Auth recovery & verification UX', () => {
    it('ResetPasswordForm exibe campos de senha e confirmação quando há sessão de recuperação', () => {
        const html = renderToStaticMarkup(
            <ResetPasswordForm onCancel={vi.fn()} onComplete={vi.fn()} hasSession={true} />
        );
        expect(html).toContain('Nova senha');
        expect(html).toContain('Confirmar nova senha');
        expect(html).toContain('Salvar nova senha');
    });

    it('ResetPasswordForm exibe aviso amigável quando o link de recuperação expirou', () => {
        const html = renderToStaticMarkup(
            <ResetPasswordForm onCancel={vi.fn()} onComplete={vi.fn()} hasSession={false} />
        );
        expect(html).toContain('expirou ou é inválido');
        expect(html).toContain('Voltar para o login');
        expect(html).not.toContain('Salvar nova senha');
    });

    it('EmailVerificationForm renderiza o e-mail destinatário e a opção de reenvio', () => {
        const html = renderToStaticMarkup(
            <EmailVerificationForm email="direcao@escola.edu.br" onBack={vi.fn()} />
        );
        expect(html).toContain('direcao@escola.edu.br');
        expect(html).toContain('Reenviar e-mail');
    });
});
