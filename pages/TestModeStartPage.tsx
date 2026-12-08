import React from 'react';
import AuthFrame, { AuthAction, AuthHeading } from '../components/auth/AuthFrame';

export default function TestModeStartPage({ onStart }: { onStart: () => void }) {
  return <AuthFrame><div className="ha-view">
    <AuthHeading title="Experimente o Horium">Conheça o planejamento guiado e prepare uma grade de teste para sua escola.</AuthHeading>
    <ol className="ha-test-steps">
      {['Identifique sua escola', 'Configure a semana letiva', 'Adicione as disciplinas', 'Organize as turmas'].map((step, index) => <li key={step}><span>{String(index + 1).padStart(2, '0')}</span>{step}</li>)}
    </ol>
    <AuthAction type="button" onClick={onStart}>Iniciar modo de teste</AuthAction>
  </div></AuthFrame>;
}
