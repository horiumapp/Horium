import React, { useId, useState } from 'react';
import Brand from '../Brand';
import ScheduleArtwork from './ScheduleArtwork';
import './auth.css';

const paths = {
  mail: <><rect x="3" y="5" width="18" height="14" rx="3"/><path d="m4 7 8 6 8-6"/></>,
  lock: <><rect x="5" y="10" width="14" height="11" rx="3"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2"/></>,
  eye: <><path d="M2 12s3.7-7 10-7 10 7 10 7-3.7 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="2.6"/></>,
  hidden: <><path d="m3 3 18 18M9 5.5a11 11 0 0 1 3-.5c6.3 0 10 7 10 7a21 21 0 0 1-3 3.8M15.5 18.3a11 11 0 0 1-3.5.7C5.7 19 2 12 2 12a20 20 0 0 1 4.1-4.8"/></>,
  arrow: <path d="M4 12h15m-6-6 6 6-6 6"/>,
  layers: <><path d="m3 8 9-5 9 5-9 5-9-5Zm0 5 9 5 9-5m-18 5 9 5 9-5"/></>,
};
export function AuthIcon({ name }: { name: keyof typeof paths }) {
  return <svg className="ha-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">{paths[name]}</svg>;
}

export function AuthField({ label, type, ...props }: React.InputHTMLAttributes<HTMLInputElement> & { label: string; type: 'email' | 'password' }) {
  const [visible, setVisible] = useState(false);
  const id = useId();
  return <div className="ha-field">
    <label htmlFor={id}>{label}</label>
    <div className="ha-input">
      <AuthIcon name={type === 'email' ? 'mail' : 'lock'}/>
      <input {...props} type={visible ? 'text' : type} id={id}/>
      {type === 'password' && <button className="ha-visibility" type="button" aria-pressed={visible} aria-label={`${visible ? 'Ocultar' : 'Mostrar'} ${label.toLowerCase()}`} onClick={() => setVisible(!visible)}><AuthIcon name={visible ? 'hidden' : 'eye'}/></button>}
    </div>
  </div>;
}
export function AuthHeading({ title, children }: { title: string; children: React.ReactNode }) {
  return <header className="ha-heading"><h1>{title}</h1><p>{children}</p></header>;
}
export function AuthAction({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="submit" className="ha-action" {...props}>{children}<AuthIcon name="arrow"/></button>;
}
export function AuthFeedback({ children, success = false }: { children: React.ReactNode; success?: boolean }) {
  return children ? <p className={`ha-feedback ${success ? 'is-success' : ''}`} role={success ? 'status' : 'alert'}>{children}</p> : null;
}

export default function AuthFrame({ children }: { children: React.ReactNode }) {
  return <div className="ha-shell">
    <aside className="ha-presentation" aria-label="Horium, planejamento escolar">
      <Brand className="ha-brand"/>
      <div className="ha-story">
        <h2>Cada aula no<br/><span>seu tempo.</span></h2>
        <p>Turmas, professores e disciplinas em sintonia.<br/>Planeje a semana da sua escola com o Horium.</p>
        <figure className="ha-figure"><ScheduleArtwork/><figcaption><span className="ha-caption-dash"/>Planejamento semanal</figcaption></figure>
      </div>
    </aside>
    <div className="ha-work"><Brand className="ha-brand ha-mobile-brand"/><div className="ha-form-pane">{children}</div></div>
  </div>;
}
