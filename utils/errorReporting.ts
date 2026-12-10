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

const getErrorWebhookUrl = (): string | undefined => {
    try {
        const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
        const url = env?.VITE_ERROR_WEBHOOK_URL?.trim();
        if (url && url.startsWith('https://')) return url;
    } catch {
        // Ambiente sem import.meta.env
    }
    return undefined;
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

    const webhookUrl = getErrorWebhookUrl();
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
