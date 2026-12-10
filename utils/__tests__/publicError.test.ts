import { describe, expect, it } from 'vitest';
import { toPublicError } from '../publicError';

describe('toPublicError', () => {
    it('esconde detalhe interno do banco', () => {
        expect(toPublicError({
            message: 'new row violates row-level security policy for table "licenses"',
            code: '42501',
        }, 'Não foi possível concluir.')).toBe('Não foi possível concluir.');
    });

    it('mostra a frase fixa de uma regra nossa, sem o valor enviado', () => {
        expect(toPublicError({
            message: 'Duração de plano inválida: 5 anos',
        }, 'Falha')).toBe('Duração de plano inválida.');
    });

    it('mantém uma mensagem nossa já escrita para o usuário', () => {
        expect(toPublicError(
            new Error('Caminho de comprovante inválido ou inseguro.'),
            'Falha'
        )).toBe('Caminho de comprovante inválido ou inseguro.');
    });

    it('permite novas mensagens de cota e reuso de comprovante e traduz limite de payload', () => {
        expect(toPublicError(
            new Error('Este comprovante já foi utilizado em outro pedido de licença.'),
            'Falha'
        )).toBe('Este comprovante já foi utilizado em outro pedido de licença.');

        expect(toPublicError(
            new Error('Limite máximo de 50 grades ativas atingido. Exclua grades antigas para criar novas.'),
            'Falha'
        )).toBe('Limite máximo de 50 grades ativas atingido. Exclua grades antigas para criar novas.');

        expect(toPublicError(
            { message: 'new row for relation "schedules" violates check constraint "chk_schedules_data_size"' },
            'Falha'
        )).toBe('A grade excedeu o tamanho máximo permitido (2 MB). Reduza o tamanho da logo ou dos dados.');
    });
});
