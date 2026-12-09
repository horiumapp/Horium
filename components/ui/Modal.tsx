
import React, { useEffect } from 'react';

interface ModalProps {
    isOpen: boolean;
    onClose: () => void;
    title?: string;
    children: React.ReactNode;
    size?: 'sm' | 'md' | 'lg' | 'xl' | 'full';
    headerColor?: string; // Optional custom header color
    scrollable?: boolean;
}

export const Modal: React.FC<ModalProps> = ({
    isOpen,
    onClose,
    title,
    children,
    size = 'md',
    headerColor = 'bg-primary',
    scrollable = true
}) => {
    useEffect(() => {
        if (!isOpen) return;
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') onClose();
        };
        const prevOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        document.addEventListener('keydown', handleKeyDown);
        return () => {
            document.body.style.overflow = prevOverflow;
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, [isOpen, onClose]);

    if (!isOpen) return null;

    const maxWidths = {
        sm: 'max-w-md',
        md: 'max-w-xl',
        lg: 'max-w-3xl',
        xl: 'max-w-5xl',
        full: 'max-w-[calc(100vw-2rem)]'
    };

    return (
        <div
            className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/55 backdrop-blur-sm p-4 animate-in fade-in duration-200"
            role="presentation"
            onClick={onClose}
        >
            <div
                className={`w-full ${maxWidths[size]} bg-white dark:bg-gray-900 rounded-2xl shadow-2xl overflow-hidden animate-in zoom-in-95 duration-200 border border-gray-200 dark:border-gray-800`}
                role="dialog"
                aria-modal="true"
                aria-label={title || 'Janela de diálogo'}
                onClick={(e) => e.stopPropagation()}
            >
                {title && (
                    <div className={`${headerColor} p-6 text-white flex justify-between items-center`}>
                        <div className="flex items-center gap-2">
                            <h3 className="text-xl font-bold uppercase tracking-wide">
                                {title}
                            </h3>
                        </div>
                        <button
                            onClick={onClose}
                            aria-label="Fechar janela"
                            className="size-10 rounded-full bg-white/10 flex items-center justify-center hover:bg-white/20 transition-all shrink-0"
                        >
                            <span className="material-symbols-outlined">close</span>
                        </button>
                    </div>
                )}
                <div className={scrollable ? 'max-h-[80vh] overflow-y-auto custom-scrollbar' : 'flex h-[min(860px,calc(100vh-2rem))] min-h-0 flex-col overflow-hidden'}>
                    {children}
                </div>
            </div>
        </div>
    );
};
