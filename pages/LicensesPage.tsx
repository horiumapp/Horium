import React, { useState } from 'react';
import { LicenseSelection } from '../components/licenses/LicenseSelection';
import PlansPage from './PlansPage';
import { BudgetRequest } from '../components/licenses/BudgetRequest';
import { SetupData } from '../types';

interface LicensesPageProps {
  onBack: () => void;
  onStartTestMode: () => void;
  scheduleId?: string;
  schedules?: SetupData[];
  onCreateSchedule?: () => void;
}

type LicenseView = 'selection' | 'purchase' | 'budget';

export const LicensesPage: React.FC<LicensesPageProps> = ({ onBack, onStartTestMode, scheduleId, schedules, onCreateSchedule }) => {
  const [view, setView] = useState<LicenseView>('selection');

  const handleBackToSelection = () => setView('selection');

  return (
    <div className="license-workspace flex-1 min-h-[calc(100vh-64px)] overflow-y-auto">
      {view === 'selection' && (
        <LicenseSelection
          onSelectPurchase={() => setView('purchase')}
          onSelectBudget={() => setView('budget')}
          onStartTestMode={onStartTestMode}
          onBack={onBack}
        />
      )}

      {view === 'purchase' && (
        <PlansPage
          scheduleId={scheduleId}
          schedules={schedules}
          onCreateSchedule={onCreateSchedule}
          onBackToStart={handleBackToSelection}
        />
      )}

      {view === 'budget' && (
        <BudgetRequest
          onBack={handleBackToSelection}
        />
      )}
    </div>
  );
};

export default LicensesPage;