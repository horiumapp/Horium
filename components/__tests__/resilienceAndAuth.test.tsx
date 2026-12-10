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
    clearRecentClientErrors,
    parseSentryDsn,
    buildSentryEnvelope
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

    it('parseSentryDsn valida DSN HTTPS e rejeita URLs inválidas ou HTTP inseguro', () => {
        expect(
            parseSentryDsn('https://abc123@o450000.ingest.us.sentry.io/450111222')
        ).toEqual({
            dsn: 'https://abc123@o450000.ingest.us.sentry.io/450111222',
            envelopeUrl: 'https://o450000.ingest.us.sentry.io/api/450111222/envelope/?sentry_key=abc123&sentry_version=7'
        });
        expect(parseSentryDsn('http://abc123@o450000.ingest.sentry.io/450111')).toBeNull();
        expect(parseSentryDsn('not-a-dsn')).toBeNull();
    });

    it('buildSentryEnvelope gera envelope JSON de 3 linhas com URL sanitizada e exceção', () => {
        const report = reportClientError(new TypeError('Falha ao renderizar'), {
            source: 'ErrorBoundary',
            componentStack: '\n    at App'
        });
        const envelope = buildSentryEnvelope('https://key99@o123.ingest.sentry.io/98765', report, 'production');

        expect(envelope).not.toBeNull();
        expect(envelope!.url).toBe('https://o123.ingest.sentry.io/api/98765/envelope/?sentry_key=key99&sentry_version=7');
        const lines = envelope!.body.split('\n');
        expect(lines).toHaveLength(3);
        const payload = JSON.parse(lines[2]);
        expect(payload.level).toBe('error');
        expect(payload.environment).toBe('production');
        expect(payload.tags.source).toBe('ErrorBoundary');
        expect(payload.exception.values[0]).toEqual({ type: 'TypeError', value: 'Falha ao renderizar' });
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
