import React from 'react';
import { reportClientError } from '../utils/errorReporting';

interface ErrorBoundaryProps {
    children: React.ReactNode;
}

interface ErrorBoundaryState {
    hasError: boolean;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
    declare props: Readonly<ErrorBoundaryProps>;
    declare state: ErrorBoundaryState;
    declare setState: (state: Partial<ErrorBoundaryState>) => void;

    constructor(props: ErrorBoundaryProps) {
        super(props);
        this.state = { hasError: false };
    }

    static getDerivedStateFromError(_error: Error): ErrorBoundaryState {
        return { hasError: true };
    }

    componentDidCatch(error: Error, info: { componentStack?: string | null }): void {
        reportClientError(error, {
            source: 'ErrorBoundary',
            componentStack: info.componentStack || undefined,
        });
    }

    private handleRetry = (): void => {
        this.setState({ hasError: false });
    };

    private handleReload = (): void => {
        if (typeof window !== 'undefined') {
            window.location.reload();
        }
    };

    render(): React.ReactNode {
        if (!this.state.hasError) {
            return this.props.children;
        }

        return (
            <div
                role="alert"
                className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-10 text-slate-800 dark:bg-slate-950 dark:text-slate-100"
            >
                <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-lg dark:border-slate-800 dark:bg-slate-900">
                    <span
                        aria-hidden="true"
                        className="material-symbols-outlined mb-3 text-4xl text-rose-500"
                    >
                        error
                    </span>
                    <h1 className="mb-2 text-lg font-bold">Algo deu errado na interface</h1>
                    <p className="mb-6 text-sm text-slate-600 dark:text-slate-300">
                        Seus dados já salvos permanecem protegidos no servidor. Tente reabrir esta tela ou recarregar o aplicativo.
                    </p>
                    <div className="flex flex-wrap justify-center gap-3">
                        <button
                            type="button"
                            onClick={this.handleRetry}
                            className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                        >
                            Tentar novamente
                        </button>
                        <button
                            type="button"
                            onClick={this.handleReload}
                            className="rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-white hover:opacity-95"
                        >
                            Recarregar aplicativo
                        </button>
                    </div>
                </div>
            </div>
        );
    }
}
