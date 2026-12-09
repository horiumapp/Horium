import React from 'react';
import { SetupData } from '../types';
import { TimetableResultView } from '../components/result/TimetableResultView';

interface TimetableResultProps {
  data: SetupData;
  setData?: React.Dispatch<React.SetStateAction<SetupData>>;
  onReprocess: () => void;
  onLicenseNeeded?: () => void;
  activeLicenseStatus?: string;
  isAdmin?: boolean;
}

const TimetableResult: React.FC<TimetableResultProps> = ({
  data,
  setData,
  onReprocess,
  onLicenseNeeded,
  activeLicenseStatus,
  isAdmin
}) => {
  return (
    <div className="tt-page min-w-0 flex-1 px-2 sm:px-5">
      <TimetableResultView
        data={data}
        setData={setData}
        onReprocess={onReprocess}
        onLicenseNeeded={onLicenseNeeded}
        activeLicenseStatus={activeLicenseStatus}
        isAdmin={isAdmin}
        isStandalonePage={true}
      />
    </div>
  );
};

export default TimetableResult;
