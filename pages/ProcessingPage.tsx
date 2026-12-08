import React from 'react';
import { GenerationProgress } from '../components/wizard/GenerationProgress';

interface ProcessingPageProps {
  onComplete: () => void;
  onCancel?: () => void;
  isMuted?: boolean;
  progress: number;
  message: string;
}

const ProcessingPage: React.FC<ProcessingPageProps> = ({ onComplete, onCancel, progress, message }) => (
  <GenerationProgress progress={progress} message={message} onCancel={progress < 100 ? onCancel : undefined} onComplete={onComplete} />
);

export default ProcessingPage;
