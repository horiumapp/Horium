
import React from 'react';
import { GenerationProgress } from './GenerationProgress';

interface Step7ProcessProps {
    progress: number;
    message?: string;
    onBack?: () => void;
}

export const Step7Process: React.FC<Step7ProcessProps> = ({ progress, message, onBack }) => (
  <GenerationProgress progress={progress} message={message} onCancel={onBack} />
);
