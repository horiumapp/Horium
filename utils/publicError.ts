const SAFE_EXACT = new Set([
    'Usuário não autenticado.',
    'A grade especificada não pertence ao usuário autenticado.',
    'Caminho de comprovante inválido ou inseguro.',
    'Comprovante não encontrado no armazenamento do usuário.',
    'Caminho de anexo inválido ou inseguro.',
    'Horário não encontrado.',
    'Acesso negado.',
    'Status inválido. Deve ser aberto, em_andamento ou fechado.',
    'Acesso negado. Apenas administradores podem acessar esta função.',
    'Acesso negado. Apenas administradores podem aprovar licenças.',
    'Acesso negado. Apenas administradores podem rejeitar licenças.',
    'Acesso negado. Apenas administradores podem excluir licenças.',
    'Acesso negado. Apenas administradores podem atualizar chamados.',
    'Acesso negado. Apenas administradores podem enviar notificações.',
    'Para visualizar as tabelas e exportar os resultados, é necessário possuir uma licença ativa para esta grade.',
    'Tipo de arquivo não permitido. Apenas imagens (PNG, JPG, WEBP) e PDF são aceitos.',
    'O arquivo excede o limite máximo de 5MB.',
    'Envie o comprovante em PNG, JPG, WEBP ou PDF.',
    'O comprovante precisa ter no máximo 5 MB.',
    'Envie o anexo em PNG, JPG, WEBP ou PDF.',
    'O anexo precisa ter no máximo 5 MB.',
    'Apenas o status de leitura da notificação pode ser atualizado.',
    'A grade (schedule_id) é obrigatória para solicitar licença.',
    'Há pedidos pendentes demais. Aguarde a análise ou cancele um pedido antigo.',
    'O comprovante de pagamento é obrigatório.',
    'Data de validade inválida ou no passado.',
    'Licença não encontrada.',
    'Este comprovante já foi utilizado em outro pedido de licença.',
    'Licença já foi rejeitada.',
    'Apenas licenças pendentes podem ser rejeitadas.',
    'Limite máximo de 50 grades ativas atingido. Exclua grades antigas para criar novas.',
    'Você já possui 5 chamados abertos. Aguarde o atendimento antes de abrir outro.',
    'Assunto do chamado inválido (1 a 200 caracteres).',
    'Descrição do chamado inválida (1 a 5000 caracteres).',
    'Anexo não encontrado no armazenamento do usuário.',
]);

const SAFE_PREFIXES: { prefix: string; message: string }[] = [
    { prefix: 'Duração de plano inválida', message: 'Duração de plano inválida.' },
    { prefix: 'Quantidade de turmas inválida', message: 'Quantidade de turmas inválida.' },
    { prefix: 'A quantidade contratada', message: 'A quantidade contratada não pode ser menor que o total de turmas da grade.' },
];

const readMessage = (error: unknown) => {
    if (typeof error === 'string') return error.trim();
    if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
        return error.message.trim();
    }
    return '';
};

export const toPublicError = (error: unknown, fallback: string) => {
    const message = readMessage(error);
    if (message === 'User not authenticated') return 'Sessão inválida. Faça login novamente.';
    if (SAFE_EXACT.has(message)) return message;
    if (message.includes('chk_schedules_data_size')) {
        return 'A grade excedeu o tamanho máximo permitido (2 MB). Reduza o tamanho da logo ou dos dados.';
    }
    if (message.includes('chk_schedule_solutions_size')) {
        return 'O resultado da grade excedeu o tamanho máximo permitido (1 MB).';
    }

    const matched = SAFE_PREFIXES.find((item) => message.startsWith(item.prefix));
    return matched?.message ?? fallback;
};
