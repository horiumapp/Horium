-- Hardening de paywall, integridade de OCC, validação de chamados,
-- proteção contra adulteração de anexos no Storage e auditoria complementar.
-- Aplicar uma vez no SQL Editor. Não reexecutar schema.sql inteiro.

-- ---------------------------------------------------------------------------
-- 1) Paywall: checar owner, validade e classes_amount tanto para licença
--    vinculada quanto legada, com leitura segura de data->'classes'.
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
              AND (l.schedule_id = p_schedule_id OR l.schedule_id IS NULL)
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

-- ---------------------------------------------------------------------------
-- 2) Revogação: mesma regra estrita de classes_amount e JSONB seguro
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.reject_license_rpc(UUID);
CREATE OR REPLACE FUNCTION public.reject_license_rpc(
    p_license_id UUID
)
RETURNS VOID AS $$
DECLARE
    v_user_id UUID;
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Acesso negado. Apenas administradores podem rejeitar licenças.';
    END IF;

    UPDATE public.licenses
    SET payment_status = 'Rejeitado',
        valid_until = NULL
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
              AND (l.schedule_id = s.id OR l.schedule_id IS NULL)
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

    DELETE FROM public.licenses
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
              AND (l.schedule_id = s.id OR l.schedule_id IS NULL)
      );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, pg_temp;

-- ---------------------------------------------------------------------------
-- 3) Pedido de licença: lock por usuário, comprovante obrigatório e grade ativa
-- ---------------------------------------------------------------------------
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

    INSERT INTO public.licenses (
        user_id,
        schedule_id,
        payment_date,
        classes_amount,
        value_paid,
        payment_method,
        payment_status,
        receipt_url
    ) VALUES (
        auth.uid(),
        p_schedule_id,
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
-- 4) Aprovação: validar validade e existência da licença + cupo legado
-- ---------------------------------------------------------------------------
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
    v_already_approved BOOLEAN;
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Acesso negado. Apenas administradores podem aprovar licenças.';
    END IF;

    IF p_valid_until IS NULL OR p_valid_until < public.business_today() THEN
        RAISE EXCEPTION 'Data de validade inválida ou no passado.';
    END IF;

    SELECT payment_status = 'Aprovado' INTO v_already_approved
    FROM public.licenses
    WHERE id = p_license_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Licença não encontrada.';
    END IF;

    IF v_already_approved IS TRUE THEN
        RETURN;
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
            SET schedule_id = v_schedule_id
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

-- ---------------------------------------------------------------------------
-- 5) OCC: impedir regressão de schedules.version no banco
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.protect_schedule_version()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NEW.version IS NULL THEN
        NEW.version := COALESCE(OLD.version, 0) + 1;
    ELSIF OLD.version IS NOT NULL AND NEW.version < OLD.version THEN
        RAISE EXCEPTION 'Versão da grade inválida.';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_schedule_version ON public.schedules;
CREATE TRIGGER trg_protect_schedule_version
BEFORE UPDATE ON public.schedules
FOR EACH ROW
EXECUTE FUNCTION public.protect_schedule_version();

-- ---------------------------------------------------------------------------
-- 6) Storage DELETE: impedir exclusão de comprovantes/anexos referenciados
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Users can delete own receipts" ON storage.objects;
CREATE POLICY "Users can delete own receipts" ON storage.objects
FOR DELETE TO authenticated
USING (
    bucket_id = 'receipts'
    AND (
        public.is_admin()
        OR (
            (storage.foldername(name))[1] = auth.uid()::text
            AND NOT EXISTS (
                SELECT 1
                FROM public.licenses l
                WHERE l.receipt_url = name
            )
        )
    )
);

DROP POLICY IF EXISTS "Users can delete own ticket attachments" ON storage.objects;
CREATE POLICY "Users can delete own ticket attachments" ON storage.objects
FOR DELETE TO authenticated
USING (
    bucket_id = 'tickets-attachments'
    AND (
        public.is_admin()
        OR (
            (storage.foldername(name))[1] = auth.uid()::text
            AND NOT EXISTS (
                SELECT 1
                FROM public.tickets t
                WHERE t.image_url = name
            )
        )
    )
);

-- ---------------------------------------------------------------------------
-- 7) Tickets: validar tamanho/status na criação e existência do anexo
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.protect_ticket_insert()
RETURNS TRIGGER AS $$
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

    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, pg_temp;

DROP TRIGGER IF EXISTS trg_protect_ticket_insert ON public.tickets;
CREATE TRIGGER trg_protect_ticket_insert
BEFORE INSERT ON public.tickets
FOR EACH ROW
EXECUTE FUNCTION public.protect_ticket_insert();

CREATE OR REPLACE FUNCTION public.protect_ticket_attachment_path()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW.image_url IS NULL OR btrim(NEW.image_url) = '' THEN
        NEW.image_url := NULL;
        RETURN NEW;
    END IF;

    IF NEW.image_url !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[a-zA-Z0-9_\.\-]+\.(png|jpe?g|webp|pdf)$'
       OR split_part(NEW.image_url, '/', 1) IS DISTINCT FROM NEW.user_id::text THEN
        RAISE EXCEPTION 'Caminho de anexo inválido ou inseguro.';
    END IF;

    IF NOT public.is_admin() AND NEW.user_id IS DISTINCT FROM auth.uid() THEN
        RAISE EXCEPTION 'Caminho de anexo inválido ou inseguro.';
    END IF;

    IF TG_OP = 'INSERT' OR NEW.image_url IS DISTINCT FROM OLD.image_url THEN
        IF NOT EXISTS (
            SELECT 1
            FROM storage.objects o
            WHERE o.bucket_id = 'tickets-attachments'
              AND o.name = NEW.image_url
        ) THEN
            RAISE EXCEPTION 'Anexo não encontrado no armazenamento do usuário.';
        END IF;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, pg_temp;

-- ---------------------------------------------------------------------------
-- 8) Auditoria em admin_users e tickets
-- ---------------------------------------------------------------------------
DROP TRIGGER IF EXISTS trg_audit_admin_users ON public.admin_users;
CREATE TRIGGER trg_audit_admin_users
AFTER INSERT OR UPDATE OR DELETE ON public.admin_users
FOR EACH ROW EXECUTE FUNCTION public.log_audit_event();

DROP TRIGGER IF EXISTS trg_audit_tickets ON public.tickets;
CREATE TRIGGER trg_audit_tickets
AFTER INSERT OR UPDATE OR DELETE ON public.tickets
FOR EACH ROW EXECUTE FUNCTION public.log_audit_event();

-- ---------------------------------------------------------------------------
-- 9) Grants: restringir funções auxiliares e RPCs ao papel authenticated
-- ---------------------------------------------------------------------------
DO $$
DECLARE
    fn text;
BEGIN
    FOREACH fn IN ARRAY ARRAY[
        'is_admin()',
        'business_today()',
        'get_schedule_solution(uuid)',
        'request_license_order(uuid, text, integer, text)',
        'approve_license_rpc(uuid, date)',
        'reject_license_rpc(uuid)',
        'delete_license_rpc(uuid)',
        'get_pending_licenses_count_rpc()',
        'get_admin_tickets()',
        'update_ticket_status_rpc(uuid, text)',
        'send_admin_notification(uuid, text, text)',
        'is_current_user_admin()',
        'get_admin_licenses()'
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
VALUES ('0007_paywall_and_hardening')
ON CONFLICT (version) DO NOTHING;
