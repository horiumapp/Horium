import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { INITIAL_SETUP } from '../../../constants';
import SetupWizard from '../../../pages/SetupWizard';
import ProcessingPage from '../../../pages/ProcessingPage';
import TimetableResult from '../../../pages/TimetableResultNew';
import { SetupData } from '../../../types';

const subject = INITIAL_SETUP.subjects[0];
const data: SetupData = {
  ...INITIAL_SETUP, isLicensed: true, subjects: [subject],
  classes: [{ id:'c1', name:'Turma 1', students:20, room:'1', subjects:[subject.id], lessonsPerSubject:{[subject.id]:1} }],
  teachers: [{id:'t1', name:'Ana', subjects:[subject.id], department:'Artes', shifts:['Integral']}],
  fixedLessons: [{classId:'c1',teacherId:'t1',subjectId:subject.id,day:'Segunda',slotIndex:0}],
};

describe('planning screens', () => {
  it('restores the current wizard stage and shows the last known save', () => {
    const markup = renderToStaticMarkup(<SetupWizard data={{...data,id:'s1',currentStep:3,updatedAt:'2026-01-01T10:00:00Z'}} setData={vi.fn()} />);
    expect(markup.match(/aria-label="Etapa \d:/g)).toHaveLength(8);
    expect(markup).toContain('Etapa 3: Disciplinas, atual');
    expect(markup).toContain('Última sincronização');
  });
  it('keeps processing cancelable and requires a gesture to open the result', () => {
    const props = {onComplete:vi.fn(), onCancel:vi.fn(), message:'Preparando horários'};
    const pending = renderToStaticMarkup(<ProcessingPage {...props} progress={35} />);
    expect(pending).toContain('aria-valuenow="35"');
    expect(pending).toContain('Cancelar geração');
    expect(pending).not.toContain('Visualizar resultado');
    const ready = renderToStaticMarkup(<ProcessingPage {...props} progress={100} />);
    expect(ready).toContain('Visualizar resultado');
    expect(ready).not.toContain('Cancelar geração');
    expect(props.onComplete).not.toHaveBeenCalled();
  });
  it('uses the same subject color for a scheduled lesson and its legend entry', () => {
    const markup = renderToStaticMarkup(<TimetableResult data={data} onReprocess={vi.fn()} />);
    expect(markup.split(`--tt-subject:${subject.color}`).length - 1).toBe(2);
    expect(markup).toContain('Legenda de disciplinas');
    expect(markup).toContain('Ana');
    expect(markup).toContain('Imprimir');
    expect(markup).toContain('Exportar Excel');
  });
  it('mostra a logo da escola no dobro do ícone quando ela existe', () => {
    const withLogo = renderToStaticMarkup(<TimetableResult data={{ ...data, institution: { ...data.institution, name: 'CETI', logo: 'data:image/webp;base64,aGVsbG8=' } }} onReprocess={vi.fn()} />);
    expect(withLogo).toContain('src="data:image/webp;base64,aGVsbG8="');
    expect(withLogo).toContain('tt-print-logo');
    expect(withLogo).not.toContain('Gerada em');
    expect(withLogo).not.toContain('>school<');
    const withoutLogo = renderToStaticMarkup(<TimetableResult data={data} onReprocess={vi.fn()} />);
    expect(withoutLogo).toContain('>school<');
    expect(withoutLogo).not.toContain('<img');
  });
  it('does not render a protected timetable without a license', () => {
    const markup = renderToStaticMarkup(<TimetableResult data={{...data,isLicensed:false}} onReprocess={vi.fn()} />);
    expect(markup).toContain('Adquirir Licença');
    expect(markup).not.toContain('tt-lesson');
    expect(markup).not.toContain('Legenda de disciplinas');
  });
});
