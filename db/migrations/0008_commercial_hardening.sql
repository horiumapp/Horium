-- Commercial pre-launch hardening (P0 + P1):
-- 1) Escopo de licença legada (is_legacy_unscoped) para evitar escalonamento via ON DELETE SET NULL
-- 2) Prevenção de reuso de comprovantes entre pedidos de licença
-- 3) Serialização por usuário e validação de transição de estado nas RPCs administrativas
-- 4) Limites de payload JSONB e cotas anti-DoS (grades ativas e chamados abertos)
-- 5) Redução de ruído no audit_logs para autosave de schedules + índices de performance + NOT NULL defensivo
-- Aplicar uma vez no SQL Editor. Não reexecutar schema.sql inteiro.

-- ---------------------------------------------------------------------------
-- 1) Escopo legado explícito em public.licenses
-- ---------------------------------------------------------------------------
ALTER TABLE public.licenses
    ADD COLUMN IF NOT EXISTS is_legacy_unscoped BOOLEAN NOT NULL DEFAULT false;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM public.schema_migrations
        WHERE version = '0008_commercial_hardening'
    ) THEN
        UPDATE public.licenses
        SET is_legacy_unscoped = true
        WHERE schedule_id IS NULL
          AND payment_status = 'Aprovado';
    END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 2) Bloqueio de reutilização de comprovante + atualização de request_license_order
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS idx_licenses_receipt_url_unique
    ON public.licenses(receipt_url)
    WHERE receipt_url IS NOT NULL;

DROP FUNCTION IF EXISTS public.request_license_order(UUID, TEXT, INTEGER, TEXT);
CREATE OR REPLACE FUNCTION public.request_license_order(
    p_schedule_id UUID,
    p_duration TEXT,
    p_classes_amount INTEGER,
    p_receipt_path TEXT
)
RETURNS UUID AS $$
DECLARE
    v_schedule_owner UUID;
    v_actual_classes_count INTEGER;
    v_price_per_class NUMERIC;
    v_total_price NUMERIC;
    v_license_id UUID;
    v_pending_count INTEGER;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Usuário não autenticado.';
    END IF;

    IF p_schedule_id IS NULL THEN
        RAISE EXCEPTION 'A grade (schedule_id) é obrigatória para solicitar licença.';
    END IF;

    IF p_duration IS NULL OR btrim(p_duration) = '' THEN
        RAISE EXCEPTION 'Duração de plano inválida.';
    END IF;

    IF p_classes_amount IS NULL OR p_classes_amount <= 0 OR p_classes_amount > 100 THEN
        RAISE EXCEPTION 'Quantidade de turmas inválida: %', p_classes_amount;
    END IF;

    IF p_receipt_path IS NULL OR btrim(p_receipt_path) = '' THEN
        RAISE EXCEPTION 'O comprovante de pagamento é obrigatório.';
    END IF;

    IF p_receipt_path !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[a-zA-Z0-9_\.\-]+\.(png|jpe?g|webp|pdf)$'
       OR split_part(p_receipt_path, '/', 1) IS DISTINCT FROM auth.uid()::text THEN
        RAISE EXCEPTION 'Caminho de comprovante inválido ou inseguro.';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('license_order:' || auth.uid()::text));

    SELECT COUNT(*) INTO v_pending_count
    FROM public.licenses
    WHERE user_id = auth.uid()
      AND payment_status IN ('Aguardando', 'under_review');

    IF v_pending_count >= 3 THEN
        RAISE EXCEPTION 'Há pedidos pendentes demais. Aguarde a análise ou cancele um pedido antigo.';
    END IF;

    SELECT user_id,
           CASE
               WHEN jsonb_typeof(data->'classes') = 'array' THEN jsonb_array_length(data->'classes')
               ELSE 0
           END
    INTO v_schedule_owner, v_actual_classes_count
    FROM public.schedules
    WHERE id = p_schedule_id AND deleted_at IS NULL;

    IF v_schedule_owner IS NULL OR v_schedule_owner IS DISTINCT FROM auth.uid() THEN
        RAISE EXCEPTION 'A grade especificada não pertence ao usuário autenticado.';
    END IF;

    IF v_actual_classes_count > 0 AND p_classes_amount < v_actual_classes_count THEN
        RAISE EXCEPTION 'A quantidade contratada (% turmas) não pode ser inferior ao total de turmas cadastradas na grade (% turmas).',
            p_classes_amount, v_actual_classes_count;
    END IF;

    IF p_duration = '06 meses' THEN
        v_price_per_class := 15.00;
    ELSIF p_duration = '1 ano' THEN
        v_price_per_class := 25.00;
    ELSIF p_duration = '2 anos' THEN
        v_price_per_class := 50.00;
    ELSE
        RAISE EXCEPTION 'Duração de plano inválida: %', p_duration;
    END IF;

    v_total_price := p_classes_amount * v_price_per_class;

    IF NOT EXISTS (
        SELECT 1
        FROM storage.objects o
        WHERE o.bucket_id = 'receipts'
          AND o.name = p_receipt_path
    ) THEN
        RAISE EXCEPTION 'Comprovante não encontrado no armazenamento do usuário.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.licenses
        WHERE receipt_url = p_receipt_path
    ) THEN
        RAISE EXCEPTION 'Este comprovante já foi utilizado em outro pedido de licença.';
    END IF;

    INSERT INTO public.licenses (
        user_id,
        schedule_id,
        is_legacy_unscoped,
        payment_date,
        classes_amount,
        value_paid,
        payment_method,
        payment_status,
        receipt_url
    ) VALUES (
        auth.uid(),
        p_schedule_id,
        false,
        public.business_today(),
        p_classes_amount,
        v_total_price,
        'PIX',
        'Aguardando',
        p_receipt_path
    ) RETURNING id INTO v_license_id;

    INSERT INTO public.notifications (user_id, title, message)
    VALUES (
        auth.uid(),
        'Pedido de licença recebido',
        'Recebemos seu comprovante. A análise leva até 2 dias úteis. Avisaremos quando a licença for aprovada ou recusada.'
    );

    RETURN v_license_id;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, pg_temp;

-- ---------------------------------------------------------------------------
-- 3) Paywall e RPCs administrativas com is_legacy_unscoped + serialização por usuário
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.get_schedule_solution(UUID);
CREATE OR REPLACE FUNCTION public.get_schedule_solution(
    p_schedule_id UUID
)
RETURNS JSONB AS $$
DECLARE
    v_owner_id UUID;
    v_is_licensed BOOLEAN;
    v_data JSONB;
    v_solution JSONB;
    v_class_count INTEGER;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Acesso negado.';
    END IF;

    SELECT user_id, is_licensed, data,
           CASE
               WHEN jsonb_typeof(data->'classes') = 'array' THEN jsonb_array_length(data->'classes')
               ELSE 0
           END
    INTO v_owner_id, v_is_licensed, v_data, v_class_count
    FROM public.schedules
    WHERE id = p_schedule_id AND deleted_at IS NULL;

    IF v_owner_id IS NULL THEN
        RAISE EXCEPTION 'Horário não encontrado.';
    END IF;

    IF v_owner_id IS DISTINCT FROM auth.uid() AND NOT public.is_admin() THEN
        RAISE EXCEPTION 'Acesso negado.';
    END IF;

    IF NOT public.is_admin() THEN
        IF NOT EXISTS (
            SELECT 1 FROM public.licenses l
            WHERE l.payment_status = 'Aprovado'
              AND (l.valid_until IS NULL OR l.valid_until >= public.business_today())
              AND l.user_id = v_owner_id
              AND COALESCE(l.classes_amount, 0) >= COALESCE(v_class_count, 0)
              AND (l.schedule_id = p_schedule_id OR (l.schedule_id IS NULL AND l.is_legacy_unscoped IS TRUE))
        ) THEN
            UPDATE public.schedules
            SET is_licensed = false,
                data = CASE
                    WHEN data ? 'fixedLessons' THEN data - 'fixedLessons'
                    ELSE data
                END,
                updated_at = timezone('utc', now())
            WHERE id = p_schedule_id
              AND (
                    is_licensed IS DISTINCT FROM false
                    OR (data ? 'fixedLessons')
              );
            RETURN '[]'::jsonb;
        END IF;
    END IF;

    IF NOT v_is_licensed THEN
        UPDATE public.schedules
        SET is_licensed = true, updated_at = timezone('utc', now())
        WHERE id = p_schedule_id;
    END IF;

    SELECT fixed_lessons INTO v_solution
    FROM public.schedule_solutions
    WHERE schedule_id = p_schedule_id;

    IF v_solution IS NULL
       OR jsonb_typeof(v_solution) <> 'array'
       OR jsonb_array_length(v_solution) = 0 THEN
        IF v_data ? 'fixedLessons' AND jsonb_typeof(v_data -> 'fixedLessons') = 'array' THEN
            v_solution := v_data -> 'fixedLessons';
        ELSE
            v_solution := '[]'::jsonb;
        END IF;
    END IF;

    RETURN v_solution;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, pg_temp;

DROP FUNCTION IF EXISTS public.approve_license_rpc(UUID, DATE);
CREATE OR REPLACE FUNCTION public.approve_license_rpc(
    p_license_id UUID,
    p_valid_until DATE
)
RETURNS VOID AS $$
DECLARE
    v_schedule_id UUID;
    v_user_id UUID;
    v_classes_amount INTEGER;
    v_payment_status TEXT;
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Acesso negado. Apenas administradores podem aprovar licenças.';
    END IF;

    IF p_valid_until IS NULL OR p_valid_until < public.business_today() THEN
        RAISE EXCEPTION 'Data de validade inválida ou no passado.';
    END IF;

    SELECT user_id INTO v_user_id
    FROM public.licenses
    WHERE id = p_license_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Licença não encontrada.';
    END IF;

    IF v_user_id IS NOT NULL THEN
        PERFORM pg_advisory_xact_lock(hashtext('license_user:' || v_user_id::text));
    END IF;

    SELECT payment_status INTO v_payment_status
    FROM public.licenses
    WHERE id = p_license_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Licença não encontrada.';
    END IF;

    IF v_payment_status = 'Aprovado' THEN
        RETURN;
    END IF;

    IF v_payment_status = 'Rejeitado' THEN
        RAISE EXCEPTION 'Licença já foi rejeitada.';
    END IF;

    UPDATE public.licenses
    SET
        payment_status = 'Aprovado',
        valid_until = p_valid_until
    WHERE id = p_license_id
    RETURNING schedule_id, user_id, classes_amount INTO v_schedule_id, v_user_id, v_classes_amount;

    IF v_schedule_id IS NULL AND v_user_id IS NOT NULL THEN
        SELECT id INTO v_schedule_id
        FROM public.schedules s
        WHERE s.user_id = v_user_id
          AND s.deleted_at IS NULL
          AND COALESCE(v_classes_amount, 0) >= (
                CASE
                    WHEN jsonb_typeof(s.data->'classes') = 'array' THEN jsonb_array_length(s.data->'classes')
                    ELSE 0
                END
          )
        ORDER BY s.created_at DESC
        LIMIT 1;

        IF v_schedule_id IS NOT NULL THEN
            UPDATE public.licenses
            SET schedule_id = v_schedule_id,
                is_legacy_unscoped = false
            WHERE id = p_license_id;
        END IF;
    END IF;

    IF v_schedule_id IS NOT NULL THEN
        UPDATE public.schedules
        SET
            is_licensed = true,
            updated_at = timezone('utc', now())
        WHERE id = v_schedule_id;
    END IF;

    IF v_user_id IS NOT NULL THEN
        INSERT INTO public.notifications (user_id, title, message)
        VALUES (
            v_user_id,
            'Licença Aprovada! 🎊',
            'Seu pagamento foi confirmado. Sua licença ficará ativa até ' || to_char(p_valid_until, 'DD/MM/YYYY') || '.'
        );
    END IF;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, pg_temp;

DROP FUNCTION IF EXISTS public.reject_license_rpc(UUID);
CREATE OR REPLACE FUNCTION public.reject_license_rpc(
    p_license_id UUID
)
RETURNS VOID AS $$
DECLARE
    v_user_id UUID;
    v_payment_status TEXT;
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Acesso negado. Apenas administradores podem rejeitar licenças.';
    END IF;

    SELECT user_id INTO v_user_id
    FROM public.licenses
    WHERE id = p_license_id;

    IF NOT FOUND THEN
        RETURN;
    END IF;

    IF v_user_id IS NOT NULL THEN
        PERFORM pg_advisory_xact_lock(hashtext('license_user:' || v_user_id::text));
    END IF;

    SELECT payment_status, user_id INTO v_payment_status, v_user_id
    FROM public.licenses
    WHERE id = p_license_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN;
    END IF;

    IF v_payment_status = 'Rejeitado' THEN
        RETURN;
    END IF;

    IF v_payment_status NOT IN ('Aguardando', 'under_review') THEN
        RAISE EXCEPTION 'Apenas licenças pendentes podem ser rejeitadas.';
    END IF;

    UPDATE public.licenses
    SET payment_status = 'Rejeitado',
        valid_until = NULL
    WHERE id = p_license_id;

    IF v_user_id IS NULL THEN
        RETURN;
    END IF;

    UPDATE public.schedules s
    SET is_licensed = false,
        data = CASE
            WHEN s.data ? 'fixedLessons' THEN s.data - 'fixedLessons'
            ELSE s.data
        END,
        updated_at = timezone('utc', now())
    WHERE s.user_id = v_user_id
      AND NOT EXISTS (
            SELECT 1
            FROM public.licenses l
            WHERE l.user_id = v_user_id
              AND l.payment_status = 'Aprovado'
              AND (l.valid_until IS NULL OR l.valid_until >= public.business_today())
              AND COALESCE(l.classes_amount, 0) >= (
                    CASE
                        WHEN jsonb_typeof(s.data->'classes') = 'array' THEN jsonb_array_length(s.data->'classes')
                        ELSE 0
                    END
              )
              AND (l.schedule_id = s.id OR (l.schedule_id IS NULL AND l.is_legacy_unscoped IS TRUE))
      );

    INSERT INTO public.notifications (user_id, title, message)
    VALUES (
        v_user_id,
        'Licença não aprovada',
        'Não confirmamos este pagamento. Você pode enviar outro comprovante ou falar com o suporte.'
    );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, pg_temp;

DROP FUNCTION IF EXISTS public.delete_license_rpc(UUID);
CREATE OR REPLACE FUNCTION public.delete_license_rpc(
    p_license_id UUID
)
RETURNS VOID AS $$
DECLARE
    v_user_id UUID;
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Acesso negado. Apenas administradores podem excluir licenças.';
    END IF;

    SELECT user_id INTO v_user_id
    FROM public.licenses
    WHERE id = p_license_id;

    IF NOT FOUND THEN
        RETURN;
    END IF;

    IF v_user_id IS NOT NULL THEN
        PERFORM pg_advisory_xact_lock(hashtext('license_user:' || v_user_id::text));
    END IF;

    DELETE FROM public.licenses
    WHERE id = p_license_id
    RETURNING user_id INTO v_user_id;

    IF v_user_id IS NULL THEN
        RETURN;
    END IF;

    UPDATE public.schedules s
    SET is_licensed = false,
        data = CASE
            WHEN s.data ? 'fixedLessons' THEN s.data - 'fixedLessons'
            ELSE s.data
        END,
        updated_at = timezone('utc', now())
    WHERE s.user_id = v_user_id
      AND NOT EXISTS (
            SELECT 1
            FROM public.licenses l
            WHERE l.user_id = v_user_id
              AND l.payment_status = 'Aprovado'
              AND (l.valid_until IS NULL OR l.valid_until >= public.business_today())
              AND COALESCE(l.classes_amount, 0) >= (
                    CASE
                        WHEN jsonb_typeof(s.data->'classes') = 'array' THEN jsonb_array_length(s.data->'classes')
                        ELSE 0
                    END
              )
              AND (l.schedule_id = s.id OR (l.schedule_id IS NULL AND l.is_legacy_unscoped IS TRUE))
      );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, pg_temp;

-- ---------------------------------------------------------------------------
-- 4) Limites anti-DoS de payload JSONB e cotas por usuário
-- ---------------------------------------------------------------------------
ALTER TABLE public.schedules DROP CONSTRAINT IF EXISTS chk_schedules_data_size;
ALTER TABLE public.schedules ADD CONSTRAINT chk_schedules_data_size
    CHECK (data IS NULL OR pg_column_size(data) <= 2097152) NOT VALID;

ALTER TABLE public.schedule_solutions DROP CONSTRAINT IF EXISTS chk_schedule_solutions_size;
ALTER TABLE public.schedule_solutions ADD CONSTRAINT chk_schedule_solutions_size
    CHECK (pg_column_size(fixed_lessons) <= 1048576) NOT VALID;

CREATE OR REPLACE FUNCTION public.protect_schedule_quota()
RETURNS TRIGGER AS $$
DECLARE
    v_active_count INTEGER;
BEGIN
    IF NOT public.is_admin() AND NEW.user_id IS NOT NULL AND NEW.deleted_at IS NULL THEN
        PERFORM pg_advisory_xact_lock(hashtext('schedule_quota:' || NEW.user_id::text));

        SELECT COUNT(*) INTO v_active_count
        FROM public.schedules
        WHERE user_id = NEW.user_id
          AND deleted_at IS NULL;

        IF v_active_count >= 50 THEN
            RAISE EXCEPTION 'Limite máximo de 50 grades ativas atingido. Exclua grades antigas para criar novas.';
        END IF;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, pg_temp;

DROP TRIGGER IF EXISTS trg_protect_schedule_quota ON public.schedules;
CREATE TRIGGER trg_protect_schedule_quota
BEFORE INSERT ON public.schedules
FOR EACH ROW
EXECUTE FUNCTION public.protect_schedule_quota();

CREATE OR REPLACE FUNCTION public.protect_ticket_insert()
RETURNS TRIGGER AS $$
DECLARE
    v_open_count INTEGER;
BEGIN
    IF NOT public.is_admin() THEN
        NEW.status := 'aberto';
    END IF;

    IF char_length(btrim(COALESCE(NEW.subject, ''))) NOT BETWEEN 1 AND 200 THEN
        RAISE EXCEPTION 'Assunto do chamado inválido (1 a 200 caracteres).';
    END IF;

    IF char_length(btrim(COALESCE(NEW.description, ''))) NOT BETWEEN 1 AND 5000 THEN
        RAISE EXCEPTION 'Descrição do chamado inválida (1 a 5000 caracteres).';
    END IF;

    IF NOT public.is_admin() AND NEW.user_id IS NOT NULL THEN
        PERFORM pg_advisory_xact_lock(hashtext('ticket_quota:' || NEW.user_id::text));

        SELECT COUNT(*) INTO v_open_count
        FROM public.tickets
        WHERE user_id = NEW.user_id
          AND status IN ('aberto', 'em_andamento');

        IF v_open_count >= 5 THEN
            RAISE EXCEPTION 'Você já possui 5 chamados abertos. Aguarde o atendimento antes de abrir outro.';
        END IF;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, pg_temp;

-- ---------------------------------------------------------------------------
-- 5) Audit logs: evitar inundação a cada autosave de 1,5s em schedules
-- ---------------------------------------------------------------------------
DROP TRIGGER IF EXISTS trg_audit_schedules ON public.schedules;
DROP TRIGGER IF EXISTS trg_audit_schedules_ins_del ON public.schedules;
DROP TRIGGER IF EXISTS trg_audit_schedules_upd ON public.schedules;

CREATE TRIGGER trg_audit_schedules_ins_del
AFTER INSERT OR DELETE ON public.schedules
FOR EACH ROW EXECUTE FUNCTION public.log_audit_event();

CREATE TRIGGER trg_audit_schedules_upd
AFTER UPDATE ON public.schedules
FOR EACH ROW
WHEN (OLD.is_licensed IS DISTINCT FROM NEW.is_licensed OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at)
EXECUTE FUNCTION public.log_audit_event();

-- ---------------------------------------------------------------------------
-- 6) Índices de performance e NOT NULL defensivo em user_id
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_audit_logs_table_created ON public.audit_logs(table_name, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON public.audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_licenses_created_at ON public.licenses(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_licenses_user_status ON public.licenses(user_id, payment_status);
CREATE INDEX IF NOT EXISTS idx_tickets_created_at ON public.tickets(created_at DESC);

DO $$
DECLARE
    tbl TEXT;
    has_nulls BOOLEAN;
BEGIN
    FOREACH tbl IN ARRAY ARRAY[
        'schedules',
        'schedule_solutions',
        'licenses',
        'notifications',
        'tickets',
        'admin_users'
    ]
    LOOP
        EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I WHERE user_id IS NULL)', tbl) INTO has_nulls;
        IF NOT has_nulls THEN
            EXECUTE format('ALTER TABLE public.%I ALTER COLUMN user_id SET NOT NULL', tbl);
        END IF;
    END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 7) Grants nas funções recriadas
-- ---------------------------------------------------------------------------
DO $$
DECLARE
    fn text;
BEGIN
    FOREACH fn IN ARRAY ARRAY[
        'get_schedule_solution(uuid)',
        'request_license_order(uuid, text, integer, text)',
        'approve_license_rpc(uuid, date)',
        'reject_license_rpc(uuid)',
        'delete_license_rpc(uuid)'
    ]
    LOOP
        BEGIN
            EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC', fn);
        EXCEPTION WHEN undefined_function THEN
            NULL;
        END;
        BEGIN
            EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM anon', fn);
        EXCEPTION WHEN undefined_object OR undefined_function THEN
            NULL;
        END;
        BEGIN
            EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated', fn);
        EXCEPTION WHEN undefined_function THEN
            NULL;
        END;
    END LOOP;
END $$;

INSERT INTO public.schema_migrations (version)
VALUES ('0008_commercial_hardening')
ON CONFLICT (version) DO NOTHING;
