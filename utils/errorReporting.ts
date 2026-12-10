export interface ClientErrorReport {
    name: string;
    message: string;
    source: string;
    url: string;
    timestamp: string;
    componentStack?: string;
}

const MAX_RECENT_ERRORS = 20;
const recentErrors: ClientErrorReport[] = [];
let globalHandlersInstalled = false;

export const sanitizeUrl = (rawUrl?: string): string => {
    const candidate = rawUrl ?? (typeof window !== 'undefined' ? window.location.href : '');
    if (!candidate) return '';

    try {
        const parsed = new URL(candidate, 'https://horium.local');
        if (candidate.startsWith('http://') || candidate.startsWith('https://')) {
            return `${parsed.origin}${parsed.pathname}`;
        }
        return parsed.pathname;
    } catch {
        return candidate.split('?')[0].split('#')[0];
    }
};

const extractErrorInfo = (error: unknown): { name: string; message: string } => {
    if (error instanceof Error) {
        return {
            name: error.name || 'Error',
            message: (error.message || 'Erro desconhecido').slice(0, 500),
        };
    }
    if (typeof error === 'string') {
        return {
            name: 'Error',
            message: error.slice(0, 500) || 'Erro desconhecido',
        };
    }
    if (error && typeof error === 'object' && 'message' in error && typeof (error as { message?: unknown }).message === 'string') {
        return {
            name: 'Error',
            message: (error as { message: string }).message.slice(0, 500),
        };
    }
    return {
        name: 'Error',
        message: 'Erro inesperado na aplicação.',
    };
};

const getEnvVar = (key: string): string | undefined => {
    try {
        const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
        const val = env?.[key]?.trim();
        return val || undefined;
    } catch {
        return undefined;
    }
};

export const parseSentryDsn = (dsn: string): { envelopeUrl: string; dsn: string } | null => {
    const trimmed = (dsn || '').trim();
    if (!trimmed) return null;
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'https:' || !parsed.username || !parsed.hostname) {
            return null;
        }
        const segments = parsed.pathname.split('/').filter(Boolean);
        const projectId = segments.pop();
        if (!projectId || !/^[A-Za-z0-9_-]+$/.test(projectId)) {
            return null;
        }
        const prefix = segments.length > 0 ? `/${segments.join('/')}` : '';
        const envelopeUrl = `${parsed.origin}${prefix}/api/${projectId}/envelope/?sentry_key=${encodeURIComponent(parsed.username)}&sentry_version=7`;
        return { envelopeUrl, dsn: trimmed };
    } catch {
        return null;
    }
};

const createEventId = (): string => {
    try {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
            return crypto.randomUUID().replace(/-/g, '');
        }
    } catch {
        // Fallback em ambientes sem randomUUID
    }
    return `${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`.padEnd(32, '0').slice(0, 32);
};

export const buildSentryEnvelope = (
    dsn: string,
    report: ClientErrorReport,
    environment = 'production'
): { url: string; body: string } | null => {
    const parsed = parseSentryDsn(dsn);
    if (!parsed) return null;

    const eventId = createEventId();
    const envelopeHeader = JSON.stringify({
        event_id: eventId,
        sent_at: new Date().toISOString(),
        dsn: parsed.dsn,
    });
    const itemHeader = JSON.stringify({ type: 'event' });
    const eventPayload = JSON.stringify({
        event_id: eventId,
        timestamp: Math.floor(Date.now() / 1000),
        platform: 'javascript',
        level: 'error',
        environment,
        ...(report.url ? { request: { url: report.url } } : {}),
        exception: {
            values: [{ type: report.name, value: report.message }],
        },
        tags: { source: report.source },
        ...(report.componentStack ? { extra: { componentStack: report.componentStack } } : {}),
    });

    return {
        url: parsed.envelopeUrl,
        body: `${envelopeHeader}\n${itemHeader}\n${eventPayload}`,
    };
};

export const getRecentClientErrors = (): readonly ClientErrorReport[] => [...recentErrors];

export const clearRecentClientErrors = (): void => {
    recentErrors.length = 0;
};

export const reportClientError = (
    error: unknown,
    context?: { source?: string; componentStack?: string }
): ClientErrorReport => {
    const { name, message } = extractErrorInfo(error);
    const report: ClientErrorReport = {
        name,
        message,
        source: context?.source || 'client',
        url: sanitizeUrl(),
        timestamp: new Date().toISOString(),
        ...(context?.componentStack
            ? { componentStack: context.componentStack.slice(0, 1000) }
            : {}),
    };

    recentErrors.push(report);
    if (recentErrors.length > MAX_RECENT_ERRORS) {
        recentErrors.splice(0, recentErrors.length - MAX_RECENT_ERRORS);
    }

    console.error('[Horium Error]', report);

    const rawWebhookUrl = getEnvVar('VITE_ERROR_WEBHOOK_URL');
    const webhookUrl = rawWebhookUrl && rawWebhookUrl.startsWith('https://') ? rawWebhookUrl : undefined;
    if (webhookUrl && typeof window !== 'undefined') {
        try {
            const body = JSON.stringify(report);
            if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
                navigator.sendBeacon(webhookUrl, new Blob([body], { type: 'application/json' }));
            } else if (typeof fetch === 'function') {
                void fetch(webhookUrl, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body,
                    keepalive: true,
                }).catch(() => undefined);
            }
        } catch {
            // Nunca propagar falhas do coletor de erros
        }
    }

    const mode = getEnvVar('MODE') || 'production';
    const sentryDsn = mode !== 'test' ? getEnvVar('VITE_SENTRY_DSN') : undefined;
    if (sentryDsn && typeof window !== 'undefined' && typeof fetch === 'function') {
        try {
            const envelope = buildSentryEnvelope(sentryDsn, report, mode);
            if (envelope) {
                void fetch(envelope.url, {
                    method: 'POST',
                    body: envelope.body,
                    keepalive: true,
                }).catch(() => undefined);
            }
        } catch {
            // Nunca propagar falhas do envio ao Sentry
        }
    }

    return report;
};

export const installGlobalErrorHandlers = (): void => {
    if (globalHandlersInstalled || typeof window === 'undefined') return;
    globalHandlersInstalled = true;

    window.addEventListener('error', (event) => {
        reportClientError(event.error ?? event.message, { source: 'window.error' });
    });

    window.addEventListener('unhandledrejection', (event) => {
        reportClientError(event.reason, { source: 'window.unhandledrejection' });
    });
};
