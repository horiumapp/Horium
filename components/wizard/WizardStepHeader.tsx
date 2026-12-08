
import React from 'react';

interface WizardStepHeaderProps {
    title: string;
    description: string;
    icon: string;
    count?: {
        label: string;
        value: number;
    };
    actions?: React.ReactNode;
}

export const WizardStepHeader: React.FC<WizardStepHeaderProps> = ({ title, description, icon, count, actions }) => {
    return (
        <div className="gw-section-head">
            <div className="relative z-10 flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
                <div className="flex-1">
                    <div className="flex items-center gap-3 mb-1">
                        <span className="gw-section-icon material-symbols-outlined" aria-hidden="true">{icon}</span>
                        <h2>{title}</h2>
                    </div>
                    <p>{description}</p>
                </div>

                <div className="flex flex-wrap items-center gap-3 relative z-20">
                    {count && (
                        <div className="flex items-center gap-2 mr-2">
                                <div className="gw-count flex flex-col items-end">
                                <span className="text-[10px] font-semibold uppercase leading-none mb-1.5 tracking-wider">{count.label}</span>
                                <span className="text-2xl font-bold leading-none">{count.value}</span>
                            </div>
                        </div>
                    )}
                    {actions}
                </div>
            </div>
        </div>
    );
};
